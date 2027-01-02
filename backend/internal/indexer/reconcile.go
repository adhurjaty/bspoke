package indexer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/bluesky-social/indigo/atproto/atclient"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/jetstream"
	"github.com/bluesky-social/jetstream-spaces/spaces"
	"github.com/jackc/pgx/v5"
)

// The reconciler (M5 T1, design in docs/M5.md S1) catches messages the
// stream missed. Every few minutes, for each recently active space, it asks
// the PDS who writes there and how far each writer's repo has got; for a
// writer that moved on since the last run it reads their changes and puts
// any message we lack (or have out of date) through the same apply path as
// the stream, so live clients and pushes see it as usual.

const (
	reconcileEvery = 5 * time.Minute
	reconcileFull  = 24 * time.Hour     // every space, active or not
	activeWindow   = 7 * 24 * time.Hour // a message or membership change this recent
	// reconcileGrace leaves the stream time to deliver a write before the
	// reconciler counts it as missed (S1: about a second normally, up to a
	// minute or so when a notification fails).
	reconcileGrace = 2 * time.Minute
	// backfillAfter: a message repaired this late is still shown but not
	// pushed (a push hours after the fact is noise).
	backfillAfter = 15 * time.Minute
)

// ReconcileStats describes the reconciler's last run (for /health, T3).
type ReconcileStats struct {
	LastRun      time.Time `json:"lastRun,omitzero"`
	DurationMs   int64     `json:"durationMs"`
	Spaces       int       `json:"spaces"`
	Repairs      int       `json:"repairs"`      // in the last run
	RepairsTotal int       `json:"repairsTotal"` // since the backend started
	Errors       int       `json:"errors"`       // spaces that failed in the last run
}

type reconcileState struct {
	sync.Mutex
	stats ReconcileStats
}

// ReconcileStats returns the last run's numbers (zero before the first run).
func (ix *Indexer) ReconcileStats() ReconcileStats {
	ix.rec.Lock()
	defer ix.rec.Unlock()
	return ix.rec.stats
}

// truthSource opens a space on the PDS for reading.
type truthSource interface {
	open(ctx context.Context, space string) (truthSpace, error)
}

type truthSpace interface {
	// writers lists the space's writers with their latest repo revision.
	writers(ctx context.Context) ([]writerRev, error)
	// chatOps lists author's chat message and reaction changes after
	// revision since ("" for all of them), oldest first.
	chatOps(ctx context.Context, author, since string) ([]recordOp, error)
}

type writerRev struct {
	author, rev string
	removed     bool
}

// errRepoGone: the writer's repo no longer exists (a deleted account).
var errRepoGone = errors.New("repo not found")

type recordOp struct {
	collection string // messageNSID or reactionNSID
	rev, rkey  string
	cid        string         // "" for a delete
	value      map[string]any // the record (nil for a delete)
}

// reconcileInterval is how often the reconciler runs (0: off).
func (ix *Indexer) reconcileInterval() time.Duration {
	switch every := ix.cfg.ReconcileEvery; {
	case every < 0:
		return 0
	case every == 0:
		return reconcileEvery
	default:
		return every
	}
}

func (ix *Indexer) reconcileLoop(ctx context.Context) {
	every := ix.reconcileInterval()
	if every == 0 {
		return // off
	}
	var lastFull time.Time
	t := time.NewTimer(every) // the stream catches up first after a start
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		full := time.Since(lastFull) >= reconcileFull
		if full {
			lastFull = time.Now()
		}
		ix.reconcileOnce(ctx, full)
		t.Reset(every)
	}
}

// reconcileOnce checks every recently active space (every space if full).
func (ix *Indexer) reconcileOnce(ctx context.Context, full bool) {
	start := time.Now()
	seq, err := ix.cursor(ctx)
	if err != nil {
		slog.Error("reconciler: cursor", "err", err)
		return
	}
	if seq == 0 {
		return // nothing indexed yet, or rebuilding (see startCursor)
	}
	spaces, err := ix.spacesToReconcile(ctx, full)
	if err != nil {
		slog.Error("reconciler: spaces", "err", err)
		return
	}
	repairs, failed := 0, 0
	for _, space := range spaces {
		n, err := ix.reconcileSpace(ctx, space, seq, full)
		repairs += n
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			failed++
			slog.Warn("reconciler: space not checked", "space", space, "err", err)
		}
	}
	ix.rec.Lock()
	ix.rec.stats = ReconcileStats{
		LastRun: start, DurationMs: time.Since(start).Milliseconds(), Spaces: len(spaces),
		Repairs: repairs, RepairsTotal: ix.rec.stats.RepairsTotal + repairs, Errors: failed,
	}
	ix.rec.Unlock()
	slog.Info("reconciler: run", "spaces", len(spaces), "full", full, "repairs", repairs, "errors", failed,
		"ms", time.Since(start).Milliseconds())
}

func (ix *Indexer) spacesToReconcile(ctx context.Context, full bool) ([]string, error) {
	rows, err := ix.cfg.DB.Query(ctx, `
		SELECT g.space_uri FROM groups g
		WHERE g.status = 'ready' AND g.space_uri IS NOT NULL AND ($1
			OR EXISTS (SELECT 1 FROM messages m WHERE m.space = g.space_uri AND m.indexed_at > now() - $2::interval)
			OR EXISTS (SELECT 1 FROM reactions r WHERE r.space = g.space_uri AND r.indexed_at > now() - $2::interval)
			OR EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = g.id
				AND (gm.joined_at > now() - $2::interval OR gm.left_at > now() - $2::interval)))
		ORDER BY g.space_uri`, full, activeWindow.String())
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// reconcileSpace compares one space with the PDS and repairs what differs.
// seq is the stream cursor: repairs are written at it, so the stream's
// later events (higher seqs) still apply over them, and its replays of
// older ones don't.
// On a full run it also reads, from the start, every writer with a message
// stored before the backend kept records, and fills those in (M11-D2).
func (ix *Indexer) reconcileSpace(ctx context.Context, space string, seq uint64, full bool) (int, error) {
	src := ix.truth
	if src == nil {
		return 0, errors.New("no PDS reader configured")
	}
	ts, err := src.open(ctx, space)
	if err != nil {
		return 0, fmt.Errorf("open: %w", err)
	}
	writers, err := ts.writers(ctx)
	if err != nil {
		return 0, fmt.Errorf("listWriters: %w", err)
	}
	saved := map[string]string{}
	rows, err := ix.cfg.DB.Query(ctx, `SELECT author_did, rev FROM reconcile_writers WHERE space = $1`, space)
	if err != nil {
		return 0, err
	}
	for rows.Next() {
		var a, r string
		if err := rows.Scan(&a, &r); err != nil {
			rows.Close()
			return 0, err
		}
		saved[a] = r
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	backfill := map[string]bool{}
	if full {
		rows, err := ix.cfg.DB.Query(ctx, `SELECT DISTINCT author_did FROM messages WHERE space = $1 AND record IS NULL AND deleted_at IS NULL`, space)
		if err != nil {
			return 0, err
		}
		authors, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return 0, err
		}
		for _, a := range authors {
			backfill[a] = true
		}
	}

	repairs := 0
	for _, w := range writers {
		if w.removed || (saved[w.author] == w.rev && !backfill[w.author]) {
			continue // membership is the group service's business (M2)
		}
		since := saved[w.author]
		if backfill[w.author] {
			since = "" // every message, to find the records
		}
		ops, err := ts.chatOps(ctx, w.author, since)
		if errors.Is(err, errRepoGone) {
			// A deleted account the space still lists as a writer (deleteAccount
			// removes members first, so only an account deleted some other way).
			// Its messages are the group service's to clear; the other writers
			// still get checked.
			slog.Info("reconciler: writer's repo is gone; skipped", "space", space, "author", w.author)
			continue
		}
		if err != nil {
			return repairs, fmt.Errorf("listOps %s: %w", w.author, err)
		}
		n, settled, err := ix.repairWriter(ctx, space, w.author, ops, seq)
		repairs += n
		if err != nil {
			return repairs, err
		}
		if !settled {
			continue // something is still within the grace period: look again next run
		}
		if _, err := ix.cfg.DB.Exec(ctx, `
			INSERT INTO reconcile_writers (space, author_did, rev) VALUES ($1, $2, $3)
			ON CONFLICT (space, author_did) DO UPDATE SET rev = EXCLUDED.rev, checked_at = now()`,
			space, w.author, w.rev); err != nil {
			return repairs, err
		}
	}
	return repairs, nil
}

// repairWriter applies the latest state of each of author's messages and
// reactions that we lack or have out of date. settled is false if any change is too recent
// to judge (the stream may still be delivering it).
func (ix *Indexer) repairWriter(ctx context.Context, space, author string, ops []recordOp, seq uint64) (n int, settled bool, err error) {
	latest := map[string]recordOp{} // by collection/rkey
	var order []string
	for _, op := range ops {
		key := op.collection + "/" + op.rkey
		if _, ok := latest[key]; !ok {
			order = append(order, key)
		}
		latest[key] = op
	}
	settled = true
	now := time.Now()
	var changes []Change
	err = pgx.BeginFunc(ctx, ix.cfg.DB, func(tx pgx.Tx) error {
		changes = changes[:0]
		n = 0
		for _, key := range order {
			op := latest[key]
			rkey := op.rkey
			if rev, err := syntax.ParseTID(op.rev); err == nil && now.Sub(rev.Time()) < reconcileGrace {
				settled = false
				continue
			}
			uri := space + "/" + author + "/" + op.collection + "/" + rkey
			table := "messages"
			if op.collection == reactionNSID {
				table = "reactions"
			}
			var cid *string
			var deleted, noRecord bool
			var rowSeq int64
			recordMissing := "false" // reactions keep no record
			if table == "messages" {
				recordMissing = "record IS NULL"
			}
			err := tx.QueryRow(ctx, `SELECT cid, deleted_at IS NOT NULL, seq, `+recordMissing+` FROM `+table+` WHERE uri = $1`, uri).Scan(&cid, &deleted, &rowSeq, &noRecord)
			exists := err == nil
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			// The backfill (M11-D2): the record of a message stored without
			// one, if the PDS still has the version we stored. Not a repair:
			// nothing the members see changes.
			if exists && !deleted && noRecord && op.value != nil && cid != nil && *cid == op.cid {
				if b := recordJSON(op.value); b != nil {
					if _, err := tx.Exec(ctx, `UPDATE messages SET record = $2 WHERE uri = $1 AND cid = $3 AND record IS NULL`, uri, b, op.cid); err != nil {
						return err
					}
				}
			}
			if exists && uint64(rowSeq) >= seq {
				continue // the stream got here first
			}
			var operation jetstream.Operation
			switch {
			case op.cid == "" && (!exists || deleted):
				continue // gone there, gone (or never here) here
			case op.cid == "":
				operation = jetstream.OpDelete
			case !exists || deleted:
				operation = jetstream.OpCreate
			case cid != nil && *cid == op.cid:
				continue // up to date
			default:
				operation = jetstream.OpUpdate
			}
			if op.cid != "" && op.value == nil {
				slog.Warn("reconciler: record without a value; skipped", "uri", uri)
				continue
			}
			ev := jetstream.Event{
				Space: space, DID: author, Seq: seq, TimeUS: now.UnixMicro(), Kind: jetstream.KindCommit,
				Commit: &jetstream.Commit{Operation: operation, Collection: op.collection, Rkey: rkey, CID: op.cid, Record: op.value},
			}
			c, err := applyEvent(ctx, tx, &ev)
			if err != nil {
				return err
			}
			if c == nil {
				continue // ignored by the usual rules (not a member then, invalid)
			}
			late := time.Duration(0)
			if tid, err := syntax.ParseTID(rkey); err == nil {
				late = now.Sub(tid.Time()).Round(time.Second)
			}
			c.Backfill = late > backfillAfter
			changes = append(changes, *c)
			n++
			slog.Warn("reconciler: repaired a record the stream missed",
				"space", space, "author", author, "collection", op.collection, "rkey", rkey, "op", c.Op, "late", late.String())
		}
		return nil
	})
	if err != nil {
		return 0, false, err
	}
	if len(changes) > 0 && ix.cfg.OnChange != nil {
		ix.cfg.OnChange(ctx, changes)
	}
	return n, settled, nil
}

// pdsTruth reads spaces on their PDS with the space's cached credential
// (blobs.go), exchanged for the group account's delegation as the sync
// service does.
type pdsTruth struct {
	ix *Indexer
}

func (p pdsTruth) open(ctx context.Context, space string) (truthSpace, error) {
	s, err := p.ix.space(ctx, space, false)
	if err != nil {
		return nil, err
	}
	return pdsSpace{s}, nil
}

type pdsSpace struct{ s *spaces.Space }

func (p pdsSpace) writers(ctx context.Context) ([]writerRev, error) {
	// Pages are ordered by space revision and a repo can reappear while
	// paging: the last entry for an author is the newest.
	index := map[string]int{}
	var out []writerRev
	var cursor *string
	for {
		page, err := p.s.ListWriters(ctx, spaces.ListWritersOptions{Cursor: cursor})
		if err != nil {
			return nil, err
		}
		for _, r := range page.Repos {
			w := writerRev{author: r.Author.String(), rev: r.RepoRev.String(), removed: r.Removed}
			if i, ok := index[w.author]; ok {
				out[i] = w
			} else {
				index[w.author] = len(out)
				out = append(out, w)
			}
		}
		if cursor = page.Cursor; cursor == nil {
			return out, nil
		}
	}
}

func (p pdsSpace) chatOps(ctx context.Context, author, since string) ([]recordOp, error) {
	did, err := syntax.ParseDID(author)
	if err != nil {
		return nil, err
	}
	opts := spaces.ListOpsOptions{}
	if since != "" {
		tid, err := syntax.ParseTID(since)
		if err != nil {
			return nil, err
		}
		opts.Since = &tid
	}
	var out []recordOp
	repo := p.s.Repo(did)
	for {
		page, err := repo.ListOps(ctx, opts)
		if apiErr := (*atclient.APIError)(nil); errors.As(err, &apiErr) && apiErr.Name == "RepoNotFound" {
			return nil, fmt.Errorf("%w: %w", errRepoGone, err)
		}
		if err != nil {
			return nil, err
		}
		for _, op := range page.Ops {
			coll := op.Collection.String()
			if coll != messageNSID && coll != reactionNSID {
				continue
			}
			m := recordOp{collection: coll, rev: op.Revision.String(), rkey: op.Rkey.String()}
			if op.CID != nil {
				m.cid = op.CID.String()
				if len(op.Value) > 0 {
					if err := json.Unmarshal(op.Value, &m.value); err != nil {
						return nil, fmt.Errorf("record %s: %w", op.Rkey, err)
					}
				}
			}
			out = append(out, m)
		}
		if page.Cursor == nil {
			return out, nil
		}
		opts.Cursor = page.Cursor
	}
}

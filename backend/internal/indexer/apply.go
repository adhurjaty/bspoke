package indexer

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/jetstream"
	"github.com/jackc/pgx/v5"
	"github.com/rivo/uniseg"

	"github.com/adhurjaty/bspoke/backend/internal/chat"
)

const (
	messageNSID  = "social.bspoke.chat.message"
	reactionNSID = "social.bspoke.chat.reaction"
)

// clockSlack allows for the gap between our clock (membership periods) and
// the author's PDS clock (the rkey TID) at either end of a membership.
const clockSlack = time.Minute

// apply writes one batch and its cursor in a single transaction, so a crash
// part-way replays the whole batch, and the seq checks make that harmless.
func (ix *Indexer) apply(ctx context.Context, events []jetstream.Event, cursor uint64) error {
	var changes []Change
	err := pgx.BeginFunc(ctx, ix.cfg.DB, func(tx pgx.Tx) error {
		changes = changes[:0]
		for i := range events {
			c, err := applyEvent(ctx, tx, &events[i])
			if err != nil {
				return err
			}
			if c != nil {
				changes = append(changes, *c)
			}
		}
		if cursor == 0 {
			return nil
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO sync_cursors (name, seq) VALUES ($1, $2)
			ON CONFLICT (name) DO UPDATE SET seq = GREATEST(sync_cursors.seq, EXCLUDED.seq), updated_at = now()`,
			cursorName, int64(cursor))
		return err
	})
	if err == nil && len(changes) > 0 && ix.cfg.OnChange != nil {
		ix.cfg.OnChange(ctx, changes)
	}
	return err
}

func (ix *Indexer) cursor(ctx context.Context) (uint64, error) {
	var seq int64
	err := ix.cfg.DB.QueryRow(ctx, `SELECT seq FROM sync_cursors WHERE name = $1`, cursorName).Scan(&seq)
	if err == pgx.ErrNoRows {
		return 0, nil
	}
	return uint64(seq), err
}

func applyEvent(ctx context.Context, tx pgx.Tx, ev *jetstream.Event) (*Change, error) {
	c := ev.Commit
	if c == nil || (c.Collection != messageNSID && c.Collection != reactionNSID) {
		return nil, nil // sync markers, scope changes, group records
	}
	log := slog.With("space", ev.Space, "author", ev.DID, "rkey", c.Rkey, "seq", ev.Seq)
	var groupID string
	err := tx.QueryRow(ctx, `SELECT id FROM groups WHERE space_uri = $1`, ev.Space).Scan(&groupID)
	if err == pgx.ErrNoRows {
		return nil, nil // a space of our type that isn't one of our groups
	}
	if err != nil {
		return nil, err
	}
	tid, err := syntax.ParseTID(c.Rkey)
	if err != nil {
		log.Warn("indexer: record key isn't a TID; ignored", "collection", c.Collection)
		return nil, nil
	}
	if c.Collection == reactionNSID {
		return applyReaction(ctx, tx, ev, groupID, tid)
	}
	uri := ev.Space + "/" + ev.DID + "/" + messageNSID + "/" + c.Rkey
	at := time.UnixMicro(ev.TimeUS)

	if c.Operation == jetstream.OpDelete {
		// A delete replayed over a tombstone (a rebuild, see startCursor)
		// moves the seq on but isn't a change.
		var wasDeleted bool
		err := tx.QueryRow(ctx, `
			WITH old AS (SELECT deleted_at IS NOT NULL AS deleted FROM messages WHERE uri = $1)
			UPDATE messages SET text = '', images = NULL, record = NULL, deleted_at = COALESCE(deleted_at, $2), seq = $3
			WHERE uri = $1 AND seq < $3
			RETURNING (SELECT deleted FROM old)`, uri, at, int64(ev.Seq)).Scan(&wasDeleted)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && wasDeleted) {
			return nil, nil
		}
		return changed(err, "delete", ev, uri)
	}

	text, topic, created, ok := parseMessage(c.Record)
	if !ok {
		log.Warn("indexer: invalid message record; ignored")
		return nil, nil
	}
	sent := tid.Time()
	if created.IsZero() {
		created = sent
	}
	member, err := wasMember(ctx, tx, groupID, ev.DID, sent)
	if err != nil {
		return nil, err
	}
	if !member {
		log.Info("indexer: message from outside a membership period; ignored")
		return nil, nil
	}
	var edited *time.Time
	if c.Operation == jetstream.OpUpdate {
		edited = &at
	}
	// The change is classified from the row as it was, not the stream's
	// operation: a message is "create" only the first time we store it
	// (that's what pushes), and the same content arriving again (a rebuild,
	// or a rejoin's backfill) moves the seq on without being a change.
	var isNew, wasDeleted, sameImages bool
	var oldCID, oldText, oldTopic *string
	err = tx.QueryRow(ctx, `
		WITH old AS (SELECT cid, text, topic, images, deleted_at IS NOT NULL AS deleted FROM messages WHERE uri = $1)
		INSERT INTO messages (uri, space, author_did, rkey, topic, text, cid, created_at, sent_at, edited_at, seq, images, record)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
		ON CONFLICT (uri) DO UPDATE SET
			topic = EXCLUDED.topic, text = EXCLUDED.text, cid = EXCLUDED.cid, created_at = EXCLUDED.created_at,
			edited_at = COALESCE(EXCLUDED.edited_at, messages.edited_at), deleted_at = NULL, seq = EXCLUDED.seq,
			images = EXCLUDED.images, record = EXCLUDED.record
		WHERE messages.seq < EXCLUDED.seq
		RETURNING NOT EXISTS (SELECT 1 FROM old), COALESCE((SELECT deleted FROM old), false),
			(SELECT cid FROM old), (SELECT text FROM old), (SELECT topic FROM old),
			(SELECT images FROM old) IS NOT DISTINCT FROM $12::jsonb`,
		uri, ev.Space, ev.DID, c.Rkey, topic, text, nullable(c.CID), created, sent, edited, int64(ev.Seq),
		imagesJSON(parseImages(c.Record)), recordJSON(c.Record)).
		Scan(&isNew, &wasDeleted, &oldCID, &oldText, &oldTopic, &sameImages)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return nil, nil // an older seq replayed
	case err != nil:
		return nil, err
	case isNew:
		return changed(nil, "create", ev, uri)
	case !wasDeleted && eq(oldCID, nullable(c.CID)) && eq(oldText, &text) && eq(oldTopic, &topic) && sameImages:
		return nil, nil
	}
	return changed(nil, "update", ev, uri)
}

// wasMember says whether did was a member of the group when its PDS
// accepted a record (sent). Only messages and reactions written while the
// author was a member count (M2-D5): each rejoin backfills the author's old
// records again, which are kept, but nothing written outside a membership
// period is.
func wasMember(ctx context.Context, tx pgx.Tx, groupID, did string, sent time.Time) (bool, error) {
	var member bool
	err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM group_members
		WHERE group_id = $1 AND did = $2 AND joined_at <= $3 AND (left_at IS NULL OR left_at >= $4))`,
		groupID, did, sent.Add(clockSlack), sent.Add(-clockSlack)).Scan(&member)
	return member, err
}

// applyReaction stores a reaction (M7 T2) under the same rules as messages:
// seq-checked, a tombstone on delete, members only. A stored change is
// reported as an update of the message it's on, so live clients get the
// message again with new counts (and push, which is for new messages only,
// stays quiet). A reaction on a message we don't have is kept but not
// reported: the message's view will include it once it arrives.
func applyReaction(ctx context.Context, tx pgx.Tx, ev *jetstream.Event, groupID string, tid syntax.TID) (*Change, error) {
	c := ev.Commit
	log := slog.With("space", ev.Space, "reactor", ev.DID, "rkey", c.Rkey, "seq", ev.Seq)
	uri := ev.Space + "/" + ev.DID + "/" + reactionNSID + "/" + c.Rkey
	at := time.UnixMicro(ev.TimeUS)

	if c.Operation == jetstream.OpDelete {
		var subject string
		var wasDeleted bool
		err := tx.QueryRow(ctx, `
			WITH old AS (SELECT deleted_at IS NOT NULL AS deleted FROM reactions WHERE uri = $1)
			UPDATE reactions SET deleted_at = COALESCE(deleted_at, $2), seq = $3
			WHERE uri = $1 AND seq < $3
			RETURNING subject_uri, (SELECT deleted FROM old)`, uri, at, int64(ev.Seq)).Scan(&subject, &wasDeleted)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && wasDeleted) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return reactionChange(ctx, tx, ev.Space, subject)
	}

	subject, emoji, created, ok := parseReaction(c.Record, ev.Space)
	if !ok {
		log.Warn("indexer: invalid reaction record; ignored")
		return nil, nil
	}
	sent := tid.Time()
	if created.IsZero() {
		created = sent
	}
	member, err := wasMember(ctx, tx, groupID, ev.DID, sent)
	if err != nil {
		return nil, err
	}
	if !member {
		log.Info("indexer: reaction from outside a membership period; ignored")
		return nil, nil
	}
	var isNew, wasDeleted bool
	var oldSubject, oldEmoji *string
	err = tx.QueryRow(ctx, `
		WITH old AS (SELECT subject_uri, emoji, deleted_at IS NOT NULL AS deleted FROM reactions WHERE uri = $1)
		INSERT INTO reactions (uri, space, reactor_did, rkey, subject_uri, emoji, cid, created_at, sent_at, seq)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		ON CONFLICT (uri) DO UPDATE SET
			subject_uri = EXCLUDED.subject_uri, emoji = EXCLUDED.emoji, cid = EXCLUDED.cid,
			created_at = EXCLUDED.created_at, deleted_at = NULL, seq = EXCLUDED.seq
		WHERE reactions.seq < EXCLUDED.seq
		RETURNING NOT EXISTS (SELECT 1 FROM old), COALESCE((SELECT deleted FROM old), false),
			(SELECT subject_uri FROM old), (SELECT emoji FROM old)`,
		uri, ev.Space, ev.DID, c.Rkey, subject, emoji, nullable(c.CID), created, sent, int64(ev.Seq)).
		Scan(&isNew, &wasDeleted, &oldSubject, &oldEmoji)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return nil, nil // an older seq replayed
	case err != nil:
		return nil, err
	case !isNew && !wasDeleted && eq(oldSubject, &subject) && eq(oldEmoji, &emoji):
		return nil, nil // the same reaction again (a rebuild or a rejoin's backfill)
	}
	// An update that moved a reaction to another message (the app never
	// does that) reports only the new one; the old one's count catches up on
	// the next fetch.
	return reactionChange(ctx, tx, ev.Space, subject)
}

// reactionChange reports a reaction change as an update of its message, or
// nothing if we don't have the message.
func reactionChange(ctx context.Context, tx pgx.Tx, space, subject string) (*Change, error) {
	var author string
	err := tx.QueryRow(ctx, `SELECT author_did FROM messages WHERE uri = $1`, subject).Scan(&author)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &Change{Op: "update", Space: space, URI: subject, Author: author}, nil
}

// parseReaction checks a reaction record against the lexicon's limits. The
// subject must be a message in the same space; createdAt is zero if it
// doesn't parse.
func parseReaction(rec map[string]any, space string) (subject, emoji string, created time.Time, ok bool) {
	ref, _ := rec["subject"].(map[string]any)
	subject, _ = ref["uri"].(string)
	rest, inSpace := strings.CutPrefix(subject, space+"/")
	parts := strings.Split(rest, "/")
	if !inSpace || len(parts) != 3 || parts[1] != messageNSID {
		return "", "", time.Time{}, false
	}
	if _, err := syntax.ParseDID(parts[0]); err != nil {
		return "", "", time.Time{}, false
	}
	if _, err := syntax.ParseTID(parts[2]); err != nil {
		return "", "", time.Time{}, false
	}
	emoji, _ = rec["emoji"].(string)
	if emoji == "" || len(emoji) > 64 || !utf8.ValidString(emoji) || uniseg.GraphemeClusterCount(emoji) != 1 {
		return "", "", time.Time{}, false
	}
	if s, _ := rec["createdAt"].(string); s != "" {
		if dt, err := syntax.ParseDatetimeLenient(s); err == nil {
			created = dt.Time()
		}
	}
	return subject, emoji, created, true
}

func eq(a, b *string) bool { return (a == nil && b == nil) || (a != nil && b != nil && *a == *b) }

// changed reports a row change.
func changed(err error, op string, ev *jetstream.Event, uri string) (*Change, error) {
	if err != nil {
		return nil, err
	}
	return &Change{Op: op, Space: ev.Space, URI: uri, Author: ev.DID}, nil
}

// parseMessage checks a message record against the lexicon's limits. A
// missing or invalid topic falls back to the default; createdAt is zero if
// it doesn't parse.
func parseMessage(rec map[string]any) (text, topic string, created time.Time, ok bool) {
	text, ok = rec["text"].(string)
	if !ok || len(text) > 20000 || !utf8.ValidString(text) || uniseg.GraphemeClusterCount(text) > 2000 {
		return "", "", time.Time{}, false
	}
	topic, _ = rec["topic"].(string)
	if _, err := syntax.ParseRecordKey(topic); err != nil || len(topic) > 64 {
		topic = chat.DefaultTopic
	}
	if s, _ := rec["createdAt"].(string); s != "" {
		if dt, err := syntax.ParseDatetimeLenient(s); err == nil {
			created = dt.Time()
		}
	}
	return text, topic, created, true
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// recordJSON is the record as written, for messages.record (M11-D2); nil
// (NULL) if it can't be encoded, which only loses the extra fields.
func recordJSON(rec map[string]any) []byte {
	b, err := json.Marshal(rec)
	if err != nil {
		return nil
	}
	return b
}

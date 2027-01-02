// Package viewers serves viewers published as social.bspoke.viewer records
// (M12). A viewer lives in its author's repo; publishing again overwrites
// the record, so each CID is a version. bspoke keeps every version it serves,
// record and HTML, so an install pinned to a version keeps working after the
// author publishes again or deletes the record (M12-D2, M10-D3 item 6), and
// a report names exactly what ran. Installs are private to each account
// (M12-D3). bspoke can take a viewer down, one version or all (M12-D7).
package viewers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/ipfs/go-cid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// MaxInstalls is the most viewers one account keeps installed (the lexicon
// says so too).
const MaxInstalls = 100

// staleAfter: an installed viewer's newest version is checked again when
// the account lists its installs and it's older than this.
const staleAfter = time.Hour

const datetimeLayout = "2006-01-02T15:04:05.000Z"

var (
	// ErrNotFound: no such viewer or version, or its author's PDS can't be
	// reached and bspoke has no copy.
	ErrNotFound = errors.New("viewer not found")
	// ErrTakenDown: bspoke took the viewer (or this version) down.
	ErrTakenDown = errors.New("viewer taken down")
	// ErrUnsupported: not a viewer bspoke can run yet (API version,
	// lexicons or capabilities).
	ErrUnsupported = errors.New("viewer not supported")
	// ErrTooMany: the account already has MaxInstalls.
	ErrTooMany = errors.New("too many viewers installed")
	// ErrSelf: reporting your own viewer.
	ErrSelf = errors.New("that's your own viewer")
	// ErrInvalid wraps bad parameters.
	ErrInvalid = errors.New("invalid request")
)

// Handles resolves DIDs to verified handles ("" when one doesn't verify).
type Handles interface {
	Handle(ctx context.Context, did syntax.DID) string
}

// Names gives an account's bspoke alias ("" when none).
type Names interface {
	Name(ctx context.Context, did string) string
}

// Report is a new viewer report, for the moderators.
type Report struct {
	Reporter, URI, CID, Reason, Note, Name, Author string
}

type Service struct {
	DB     *pgxpool.Pool
	Source Source
	// Handles and Names add authors' handles and aliases; nil leaves them out.
	Handles Handles
	Names   Names
	// Reported, if set, hears about each new report (the push sender alerts
	// the moderators).
	Reported func(ctx context.Context, r Report)
}

// Get describes a viewer: the version asked for (from bspoke's copy, or the
// author's PDS if bspoke hasn't seen it), or with c undefined the newest
// (from the author's PDS; bspoke's newest copy if the PDS can't be reached).
func (s *Service) Get(ctx context.Context, uri string, c cid.Cid) (*bspoke.ViewersDefs_ViewerView, error) {
	ref, err := ParseURI(uri)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	if c.Defined() {
		if v, err := s.view(ctx, uri, c.String()); !errors.Is(err, ErrNotFound) {
			return v, err
		}
	}
	latest, err := s.refresh(ctx, ref)
	switch {
	case errors.Is(err, ErrInvalidRecord):
		slog.InfoContext(ctx, "viewers: invalid record", "uri", uri, "err", err)
		return nil, ErrInvalidRecord
	case err != nil && !c.Defined() && !errors.Is(err, ErrGone):
		slog.WarnContext(ctx, "viewers: author's PDS unreachable; serving the newest copy", "uri", uri, "err", err)
		var stored string
		if qerr := s.DB.QueryRow(ctx, `SELECT latest_cid FROM viewers WHERE uri = $1`, uri).Scan(&stored); qerr != nil {
			return nil, ErrNotFound
		}
		return s.view(ctx, uri, stored)
	case err != nil:
		if !errors.Is(err, ErrGone) {
			slog.WarnContext(ctx, "viewers: author's PDS unreachable", "uri", uri, "err", err)
		}
		return nil, ErrNotFound
	case c.Defined() && !latest.Equals(c):
		return nil, ErrNotFound
	}
	return s.view(ctx, uri, latest.String())
}

// refresh reads the record's current version from its author's PDS and
// keeps it (record and HTML) if it's new.
func (s *Service) refresh(ctx context.Context, ref Ref) (cid.Cid, error) {
	c, raw, err := s.Source.Latest(ctx, ref)
	if err != nil {
		return cid.Undef, err
	}
	uri := ref.URI()
	var known bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM viewer_versions WHERE uri = $1 AND cid = $2)`, uri, c.String()).Scan(&known); err != nil {
		return cid.Undef, err
	}
	if !known {
		v, err := parseRecord(raw, c)
		if err != nil {
			return cid.Undef, err
		}
		blob := cid.Cid(v.Html.Ref)
		html, err := s.Source.Blob(ctx, ref.DID, blob, MaxHTMLSize)
		if errors.Is(err, ErrGone) {
			return cid.Undef, fmt.Errorf("%w: its HTML isn't on the author's PDS", ErrInvalidRecord)
		}
		if err != nil {
			return cid.Undef, err
		}
		if got, err := blobCID(html); err != nil || !got.Equals(blob) {
			return cid.Undef, fmt.Errorf("%w: the HTML doesn't match its CID", ErrInvalidRecord)
		}
		err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `
				INSERT INTO viewers (uri, author_did, latest_cid) VALUES ($1, $2, $3)
				ON CONFLICT (uri) DO UPDATE SET latest_cid = EXCLUDED.latest_cid, checked_at = now()`,
				uri, ref.DID.String(), c.String()); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `INSERT INTO viewer_versions (uri, cid, record, html) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
				uri, c.String(), raw, html)
			return err
		})
		return c, err
	}
	_, err = s.DB.Exec(ctx, `UPDATE viewers SET latest_cid = $2, checked_at = now() WHERE uri = $1`, uri, c.String())
	return c, err
}

// view builds one kept version's view.
func (s *Service) view(ctx context.Context, uri, c string) (*bspoke.ViewersDefs_ViewerView, error) {
	var raw []byte
	var size int64
	var author, latest string
	var takenDown bool
	err := s.DB.QueryRow(ctx, `
		SELECT v.record, length(v.html), w.author_did, w.latest_cid,
		       EXISTS (SELECT 1 FROM viewer_takedowns t WHERE t.uri = v.uri AND (t.cid IS NULL OR t.cid = v.cid))
		FROM viewer_versions v JOIN viewers w ON w.uri = v.uri
		WHERE v.uri = $1 AND v.cid = $2`, uri, c).Scan(&raw, &size, &author, &latest, &takenDown)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var rec bspoke.Viewer
	if err := json.Unmarshal(raw, &rec); err != nil {
		return nil, err
	}
	v := &bspoke.ViewersDefs_ViewerView{
		Uri:          uri,
		Cid:          c,
		Author:       s.author(ctx, author),
		Name:         rec.Name,
		Description:  rec.Description,
		Lexicons:     rec.Lexicons,
		ApiVersion:   rec.ApiVersion,
		Capabilities: rec.Capabilities,
		Source:       rec.Source,
		HtmlSize:     size,
		CreatedAt:    rec.CreatedAt,
		TakenDown:    takenDown,
	}
	if latest != c {
		v.LatestCid = &latest
	}
	return v, nil
}

func (s *Service) author(ctx context.Context, did string) *bspoke.ViewersDefs_AuthorView {
	a := &bspoke.ViewersDefs_AuthorView{Did: did}
	if s.Handles != nil {
		if d, err := syntax.ParseDID(did); err == nil {
			if h := s.Handles.Handle(ctx, d); h != "" {
				a.Handle = &h
			}
		}
	}
	if s.Names != nil {
		if n := s.Names.Name(ctx, did); n != "" {
			a.DisplayName = &n
		}
	}
	return a
}

// HTML returns one version's HTML, fetching and keeping it first if bspoke
// hasn't seen that version.
func (s *Service) HTML(ctx context.Context, uri string, c cid.Cid) ([]byte, error) {
	v, err := s.Get(ctx, uri, c)
	if err != nil {
		return nil, err
	}
	if v.TakenDown {
		return nil, ErrTakenDown
	}
	var html []byte
	err = s.DB.QueryRow(ctx, `SELECT html FROM viewer_versions WHERE uri = $1 AND cid = $2`, uri, c.String()).Scan(&html)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return html, err
}

// Installed is one of an account's installs.
type Installed struct {
	View        *bspoke.ViewersDefs_ViewerView
	InstalledAt time.Time
}

// Install pins an account to one version of a viewer, or moves its pin
// (accepting an update).
func (s *Service) Install(ctx context.Context, did, uri string, c cid.Cid) (*Installed, error) {
	if !c.Defined() {
		return nil, fmt.Errorf("%w: cid is required", ErrInvalid)
	}
	v, err := s.Get(ctx, uri, c)
	if err != nil {
		return nil, err
	}
	if v.TakenDown {
		return nil, ErrTakenDown
	}
	var raw []byte
	if err := s.DB.QueryRow(ctx, `SELECT record FROM viewer_versions WHERE uri = $1 AND cid = $2`, uri, c.String()).Scan(&raw); err != nil {
		return nil, err
	}
	if !Supported(raw) {
		return nil, ErrUnsupported
	}
	// Moving an install already kept never counts against the limit.
	var at time.Time
	err = s.DB.QueryRow(ctx, `
		INSERT INTO viewer_installs (did, uri, cid)
		SELECT $1, $2, $3
		WHERE EXISTS (SELECT 1 FROM viewer_installs WHERE did = $1 AND uri = $2)
		   OR (SELECT count(*) FROM viewer_installs WHERE did = $1) < $4
		ON CONFLICT (did, uri) DO UPDATE SET cid = EXCLUDED.cid, installed_at = now()
		RETURNING installed_at`, did, uri, c.String(), MaxInstalls).Scan(&at)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrTooMany
	}
	if err != nil {
		return nil, err
	}
	return &Installed{View: v, InstalledAt: at}, nil
}

// Uninstall removes an install and the account's choices that named it.
func (s *Service) Uninstall(ctx context.Context, did, uri string) error {
	if _, err := ParseURI(uri); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM viewer_installs WHERE did = $1 AND uri = $2`, did, uri); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM viewer_choices WHERE did = $1 AND viewer = $2`, did, uri)
		return err
	})
}

// List returns an account's installs, newest first, each at its pinned
// version. Viewers not checked for a while are checked for a newer version
// first (briefly; a slow PDS just leaves the last known one).
func (s *Service) List(ctx context.Context, did string) ([]Installed, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT i.uri, i.cid, i.installed_at, w.checked_at < now() - $2::interval
		FROM viewer_installs i JOIN viewers w ON w.uri = i.uri
		WHERE i.did = $1 ORDER BY i.installed_at DESC`, did, staleAfter.String())
	if err != nil {
		return nil, err
	}
	type row struct {
		uri, cid string
		at       time.Time
		stale    bool
	}
	var list []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.uri, &r.cid, &r.at, &r.stale); err != nil {
			rows.Close()
			return nil, err
		}
		list = append(list, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	s.refreshStale(ctx, func(yield func(string) bool) {
		for _, r := range list {
			if r.stale && !yield(r.uri) {
				return
			}
		}
	})
	out := make([]Installed, 0, len(list))
	for _, r := range list {
		v, err := s.view(ctx, r.uri, r.cid)
		if err != nil {
			return nil, err
		}
		out = append(out, Installed{View: v, InstalledAt: r.at})
	}
	return out, nil
}

// refreshStale checks the given viewers for new versions, a few at a time,
// giving up after a few seconds.
func (s *Service) refreshStale(ctx context.Context, uris func(yield func(string) bool)) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	for uri := range uris {
		ref, err := ParseURI(uri)
		if err != nil {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			if _, err := s.refresh(ctx, ref); err != nil && ctx.Err() == nil {
				slog.InfoContext(ctx, "viewers: checking for a new version", "uri", uri, "err", err)
			}
		}()
	}
	wg.Wait()
}

// CreateReport records a report of one viewer version to bspoke (replacing
// the reporter's earlier report of that viewer).
func (s *Service) CreateReport(ctx context.Context, reporter, uri string, c cid.Cid, reason, note string) error {
	if !c.Defined() || reason == "" || len(reason) > 64 {
		return fmt.Errorf("%w: cid and reason are required", ErrInvalid)
	}
	if err := text(note, 0, 3000, 300); err != nil {
		return fmt.Errorf("%w: note: %v", ErrInvalid, err)
	}
	v, err := s.Get(ctx, uri, c)
	if err != nil {
		return err
	}
	if v.Author.Did == reporter {
		return ErrSelf
	}
	_, err = s.DB.Exec(ctx, `
		INSERT INTO viewer_reports (reporter_did, uri, cid, reason, note) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (reporter_did, uri) DO UPDATE SET cid = EXCLUDED.cid, reason = EXCLUDED.reason, note = EXCLUDED.note, created_at = now()`,
		reporter, uri, c.String(), reason, note)
	if err != nil {
		return err
	}
	if s.Reported != nil {
		author := v.Author.Did
		if v.Author.Handle != nil {
			author = "@" + *v.Author.Handle
		}
		s.Reported(ctx, Report{Reporter: reporter, URI: uri, CID: c.String(), Reason: reason, Note: note, Name: v.Name, Author: author})
	}
	return nil
}

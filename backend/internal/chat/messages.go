package chat

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/profiles"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

const (
	datetimeLayout = "2006-01-02T15:04:05.000Z"
	defaultLimit   = 50
	maxLimit       = 100
)

var (
	// ErrGroupNotFound: no such group, or the caller isn't a current member
	// (the same answer, as in getMembers, so non-members learn nothing).
	ErrGroupNotFound = errors.New("group not found")
	// ErrInvalid wraps bad parameters.
	ErrInvalid = errors.New("invalid request")
)

// Handles resolves DIDs to verified handles ("" when one doesn't verify).
type Handles interface {
	Handle(ctx context.Context, did syntax.DID) string
}

// Service serves the chat methods from the indexed messages.
type Service struct {
	DB *pgxpool.Pool
	// Handles names authors; nil leaves handles out.
	Handles Handles
	// Profiles adds authors' aliases (M8-D5); nil leaves them out.
	Profiles *profiles.Service
}

// Query is a getMessages request.
type Query struct {
	Space, Topic, Cursor string
	Limit                int
}

// Messages returns a page of the space's messages, newest first, and the
// cursor for the next page ("" on the last one).
func (s *Service) Messages(ctx context.Context, caller syntax.DID, q Query) ([]*bspoke.ChatDefs_MessageView, string, error) {
	if q.Limit == 0 {
		q.Limit = defaultLimit
	}
	if q.Limit < 1 || q.Limit > maxLimit {
		return nil, "", fmt.Errorf("%w: limit must be 1 to %d", ErrInvalid, maxLimit)
	}
	if q.Topic != "" {
		if _, err := syntax.ParseRecordKey(q.Topic); err != nil || len(q.Topic) > 64 {
			return nil, "", fmt.Errorf("%w: topic isn't a valid topic slug", ErrInvalid)
		}
	}
	var before *time.Time
	var beforeURI string
	if q.Cursor != "" {
		t, uri, err := decodeCursor(q.Cursor)
		if err != nil {
			return nil, "", fmt.Errorf("%w: bad cursor", ErrInvalid)
		}
		before, beforeURI = &t, uri
	}

	var groupID string
	err := s.DB.QueryRow(ctx, `
		SELECT g.id FROM groups g JOIN group_members m ON m.group_id = g.id AND m.left_at IS NULL
		WHERE g.space_uri = $1 AND g.status = 'ready' AND m.did = $2`, q.Space, caller.String()).Scan(&groupID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", ErrGroupNotFound
	}
	if err != nil {
		return nil, "", err
	}

	rows, err := s.DB.Query(ctx, `
		SELECT m.uri, m.cid, m.author_did, m.text, m.topic, m.created_at, m.sent_at, m.edited_at, m.images, m.record,
		       EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = $2 AND gm.did = m.author_did AND gm.left_at IS NULL)
		FROM messages m
		WHERE m.space = $1 AND `+visibleTo("m", "$7")+`
		  AND ($3 = '' OR m.topic = $3)
		  AND ($4::timestamptz IS NULL OR (m.sent_at, m.uri) < ($4, $5))
		ORDER BY m.sent_at DESC, m.uri DESC
		LIMIT $6`, q.Space, groupID, q.Topic, before, beforeURI, q.Limit+1, caller.String())
	if err != nil {
		return nil, "", err
	}
	out, sents, err := scanViews(rows)
	if err != nil {
		return nil, "", err
	}
	var next string
	if len(out) > q.Limit {
		out = out[:q.Limit]
		next = encodeCursor(sents[q.Limit-1], out[q.Limit-1].Uri)
	}
	s.addNames(ctx, out)
	if err := s.addReactions(ctx, out); err != nil {
		return nil, "", err
	}
	return out, next, nil
}

// shown is the SQL condition for a message bspoke shows at all: not deleted
// by its author, not taken down by the group's owner (M4-D2).
func shown(alias string) string {
	return alias + ".deleted_at IS NULL AND " + alias + ".taken_down_at IS NULL"
}

// visibleTo adds the viewer's blocks (viewer is the SQL parameter holding
// their DID): a blocked author's messages are hidden from the blocker only.
func visibleTo(alias, viewer string) string {
	return shown(alias) + " AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_did = " + viewer +
		" AND b.subject_did = " + alias + ".author_did)"
}

// View returns one message as a member would see it, for live updates (the
// hub leaves out blockers); nil if it's deleted, taken down or gone.
func (s *Service) View(ctx context.Context, uri string) (*bspoke.ChatDefs_MessageView, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT m.uri, m.cid, m.author_did, m.text, m.topic, m.created_at, m.sent_at, m.edited_at, m.images, m.record,
		       EXISTS (SELECT 1 FROM group_members gm JOIN groups g ON g.id = gm.group_id
		               WHERE g.space_uri = m.space AND gm.did = m.author_did AND gm.left_at IS NULL)
		FROM messages m WHERE m.uri = $1 AND `+shown("m"), uri)
	if err != nil {
		return nil, err
	}
	out, _, err := scanViews(rows)
	if err != nil || len(out) == 0 {
		return nil, err
	}
	s.addNames(ctx, out)
	if err := s.addReactions(ctx, out); err != nil {
		return nil, err
	}
	return out[0], nil
}

// scanViews reads message rows (the columns Messages and View select) and
// their exact sent times.
func scanViews(rows pgx.Rows) ([]*bspoke.ChatDefs_MessageView, []time.Time, error) {
	defer rows.Close()
	out := []*bspoke.ChatDefs_MessageView{}
	var sents []time.Time // exact, for cursors (sentAt is rounded to ms)
	for rows.Next() {
		v, sent, err := scanMessage(rows)
		if err != nil {
			return nil, nil, err
		}
		out = append(out, v)
		sents = append(sents, sent)
	}
	return out, sents, rows.Err()
}

// scanMessage reads one row of messageColumns, then any extra columns.
func scanMessage(rows pgx.Rows, extra ...any) (*bspoke.ChatDefs_MessageView, time.Time, error) {
	var v bspoke.ChatDefs_MessageView
	var author bspoke.ChatDefs_AuthorView
	var cid *string
	var created, sent time.Time
	var edited *time.Time
	var images, record []byte
	dest := append([]any{&v.Uri, &cid, &author.Did, &v.Text, &v.Topic, &created, &sent, &edited, &images, &record, &author.IsMember}, extra...)
	if err := rows.Scan(dest...); err != nil {
		return nil, sent, err
	}
	if len(images) > 0 {
		// messages.images holds imageViews plus each size, which this drops.
		if err := json.Unmarshal(images, &v.Images); err != nil {
			return nil, sent, fmt.Errorf("message %s images: %w", v.Uri, err)
		}
	}
	if len(record) > 0 {
		v.Record = &bspoke.RawRecord{JSON: record}
	}
	v.Cid, v.Author = cid, &author
	v.CreatedAt, v.SentAt = created.UTC().Format(datetimeLayout), sent.UTC().Format(datetimeLayout)
	if edited != nil {
		e := edited.UTC().Format(datetimeLayout)
		v.EditedAt = &e
	}
	return &v, sent, nil
}

// addNames fills in authors' handles and aliases. A name that can't be
// looked up is left out rather than failing the request.
func (s *Service) addNames(ctx context.Context, msgs []*bspoke.ChatDefs_MessageView) {
	var dids []string
	seen := map[string]*string{}
	for _, m := range msgs {
		if _, ok := seen[m.Author.Did]; ok {
			continue
		}
		var h *string
		if s.Handles != nil {
			if name := s.Handles.Handle(ctx, syntax.DID(m.Author.Did)); name != "" {
				h = &name
			}
		}
		seen[m.Author.Did] = h
		dids = append(dids, m.Author.Did)
	}
	aliases, err := s.Profiles.Names(ctx, dids)
	if err != nil {
		slog.WarnContext(ctx, "loading aliases failed", "err", err)
	}
	for _, m := range msgs {
		m.Author.Handle = seen[m.Author.Did]
		if a, ok := aliases[m.Author.Did]; ok {
			m.Author.DisplayName = &a
		}
	}
}

// addReactions fills each message's reactions (M7-D1): one entry per emoji
// in order of first use, each with its reactors oldest first. A person's
// second record with the same emoji (two phones, say) is listed, so their
// app can delete both to take it back, but counts once.
func (s *Service) addReactions(ctx context.Context, msgs []*bspoke.ChatDefs_MessageView) error {
	if len(msgs) == 0 {
		return nil
	}
	byURI := make(map[string]*bspoke.ChatDefs_MessageView, len(msgs))
	uris := make([]string, 0, len(msgs))
	for _, m := range msgs {
		byURI[m.Uri] = m
		uris = append(uris, m.Uri)
	}
	rows, err := s.DB.Query(ctx, `
		SELECT subject_uri, emoji, reactor_did, rkey FROM reactions
		WHERE subject_uri = ANY($1) AND deleted_at IS NULL
		ORDER BY subject_uri, sent_at, uri`, uris)
	if err != nil {
		return err
	}
	defer rows.Close()
	type key struct{ subject, emoji, did string }
	seen := map[key]bool{}
	for rows.Next() {
		var subject, emoji, did, rkey string
		if err := rows.Scan(&subject, &emoji, &did, &rkey); err != nil {
			return err
		}
		m := byURI[subject]
		var r *bspoke.ChatDefs_ReactionView
		for _, e := range m.Reactions {
			if e.Emoji == emoji {
				r = e
				break
			}
		}
		if r == nil {
			r = &bspoke.ChatDefs_ReactionView{Emoji: emoji}
			m.Reactions = append(m.Reactions, r)
		}
		r.Reactors = append(r.Reactors, &bspoke.ChatDefs_ReactorView{Did: did, Rkey: rkey})
		if k := (key{subject, emoji, did}); !seen[k] {
			seen[k] = true
			r.Count++
		}
	}
	return rows.Err()
}

// A cursor is the last row's exact sent time and URI (the sort key),
// base64url-encoded so clients treat it as opaque.
func encodeCursor(sent time.Time, uri string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(strconv.FormatInt(sent.UnixMicro(), 10) + " " + uri))
}

func decodeCursor(c string) (time.Time, string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(c)
	if err != nil {
		return time.Time{}, "", err
	}
	us, uri, ok := strings.Cut(string(raw), " ")
	if !ok || uri == "" {
		return time.Time{}, "", errors.New("malformed cursor")
	}
	n, err := strconv.ParseInt(us, 10, 64)
	if err != nil {
		return time.Time{}, "", err
	}
	return time.UnixMicro(n), uri, nil
}

// Register adds the chat XRPC methods (all need service auth).
func (s *Service) Register(handle func(httpMethod, nsid string, h http.Handler)) {
	handle(http.MethodGet, "social.bspoke.chat.getMessages", http.HandlerFunc(s.getMessages))
	handle(http.MethodGet, "social.bspoke.feed.getHome", http.HandlerFunc(s.getHome))
}

func (s *Service) getMessages(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query()
	q := Query{Space: p.Get("space"), Topic: p.Get("topic"), Cursor: p.Get("cursor")}
	if q.Space == "" {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "space is required")
		return
	}
	if l := p.Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil {
			writeError(w, http.StatusBadRequest, "InvalidRequest", "limit must be a number")
			return
		}
		q.Limit = n
	}
	caller, _ := serviceauth.DID(r.Context())
	msgs, cursor, err := s.Messages(r.Context(), caller, q)
	switch {
	case errors.Is(err, ErrGroupNotFound):
		writeError(w, http.StatusNotFound, "GroupNotFound", err.Error())
	case errors.Is(err, ErrInvalid):
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
	case err != nil:
		slog.ErrorContext(r.Context(), "getMessages failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't load messages")
	default:
		out := bspoke.ChatGetMessages_Output{Messages: msgs}
		if cursor != "" {
			out.Cursor = &cursor
		}
		writeJSON(w, http.StatusOK, out)
	}
}

func writeError(w http.ResponseWriter, code int, name, msg string) {
	writeJSON(w, code, map[string]string{"error": name, "message": msg})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

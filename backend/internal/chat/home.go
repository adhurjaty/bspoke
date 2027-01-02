package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// A Skeleton picks a feed's messages: a page of message URIs, newest
// first, and the cursor for the next page ("" on the last one). It's the
// atproto feed-generator split: skeletons choose, the backend hydrates, so
// custom feeds can plug in later. Hydration drops whatever the viewer can't
// read, so a skeleton needn't be trusted.
type Skeleton interface {
	Skeleton(ctx context.Context, viewer syntax.DID, cursor string, limit int) (uris []string, next string, err error)
}

// HomeSkeleton is the home feed: every message in the groups and subgroups
// the viewer is in now, all topics, newest first.
type HomeSkeleton struct{ S *Service }

func (h HomeSkeleton) Skeleton(ctx context.Context, viewer syntax.DID, cursor string, limit int) ([]string, string, error) {
	var before *time.Time
	var beforeURI string
	if cursor != "" {
		t, uri, err := decodeCursor(cursor)
		if err != nil {
			return nil, "", fmt.Errorf("%w: bad cursor", ErrInvalid)
		}
		before, beforeURI = &t, uri
	}
	rows, err := h.S.DB.Query(ctx, `
		SELECT m.uri, m.sent_at FROM messages m
		WHERE `+visibleTo("m", "$1")+`
		  AND m.space IN (SELECT g.space_uri FROM groups g JOIN group_members gm ON gm.group_id = g.id
		                  WHERE gm.did = $1 AND gm.left_at IS NULL AND g.status = 'ready')
		  AND ($2::timestamptz IS NULL OR (m.sent_at, m.uri) < ($2, $3))
		ORDER BY m.sent_at DESC, m.uri DESC
		LIMIT $4`, viewer.String(), before, beforeURI, limit+1)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	var uris []string
	var sents []time.Time
	for rows.Next() {
		var uri string
		var sent time.Time
		if err := rows.Scan(&uri, &sent); err != nil {
			return nil, "", err
		}
		uris, sents = append(uris, uri), append(sents, sent)
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	var next string
	if len(uris) > limit {
		uris = uris[:limit]
		next = encodeCursor(sents[limit-1], uris[limit-1])
	}
	return uris, next, nil
}

// Feed runs a skeleton and hydrates its page for the viewer.
func (s *Service) Feed(ctx context.Context, sk Skeleton, viewer syntax.DID, cursor string, limit int) ([]*bspoke.FeedDefs_FeedItem, string, error) {
	if limit == 0 {
		limit = defaultLimit
	}
	if limit < 1 || limit > maxLimit {
		return nil, "", fmt.Errorf("%w: limit must be 1 to %d", ErrInvalid, maxLimit)
	}
	uris, next, err := sk.Skeleton(ctx, viewer, cursor, limit)
	if err != nil {
		return nil, "", err
	}
	items, err := s.hydrate(ctx, viewer, uris)
	return items, next, err
}

// hydrate turns message URIs into feed items, in the given order, leaving
// out messages the viewer can't see (deleted, taken down, blocked) and any
// in a space the viewer isn't in now.
func (s *Service) hydrate(ctx context.Context, viewer syntax.DID, uris []string) ([]*bspoke.FeedDefs_FeedItem, error) {
	out := []*bspoke.FeedDefs_FeedItem{}
	if len(uris) == 0 {
		return out, nil
	}
	rows, err := s.DB.Query(ctx, `
		SELECT m.uri, m.cid, m.author_did, m.text, m.topic, m.created_at, m.sent_at, m.edited_at, m.images, NULL::jsonb, -- Home has no viewer to read the record
		       EXISTS (SELECT 1 FROM group_members am WHERE am.group_id = g.id AND am.did = m.author_did AND am.left_at IS NULL),
		       g.space_uri, g.name, p.space_uri, p.name
		FROM messages m
		JOIN groups g ON g.space_uri = m.space AND g.status = 'ready'
		JOIN group_members vm ON vm.group_id = g.id AND vm.did = $2 AND vm.left_at IS NULL
		LEFT JOIN groups p ON p.id = g.parent_id
		WHERE m.uri = ANY($1) AND `+visibleTo("m", "$2"), uris, viewer.String())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byURI := map[string]*bspoke.FeedDefs_FeedItem{}
	var views []*bspoke.ChatDefs_MessageView
	for rows.Next() {
		var g bspoke.FeedDefs_GroupRef
		var pSpace, pName *string
		v, _, err := scanMessage(rows, &g.Space, &g.Name, &pSpace, &pName)
		if err != nil {
			return nil, err
		}
		if pSpace != nil && pName != nil {
			g.Parent = &bspoke.FeedDefs_ParentRef{Space: *pSpace, Name: *pName}
		}
		byURI[v.Uri] = &bspoke.FeedDefs_FeedItem{Message: v, Group: &g}
		views = append(views, v)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	s.addNames(ctx, views)
	if err := s.addReactions(ctx, views); err != nil {
		return nil, err
	}
	for _, u := range uris {
		if it := byURI[u]; it != nil {
			out = append(out, it)
		}
	}
	return out, nil
}

func (s *Service) getHome(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query()
	limit := 0
	if l := p.Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil {
			writeError(w, http.StatusBadRequest, "InvalidRequest", "limit must be a number")
			return
		}
		limit = n
	}
	caller, _ := serviceauth.DID(r.Context())
	items, cursor, err := s.Feed(r.Context(), HomeSkeleton{s}, caller, p.Get("cursor"), limit)
	switch {
	case errors.Is(err, ErrInvalid):
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
	case err != nil:
		slog.ErrorContext(r.Context(), "getHome failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't load the feed")
	default:
		out := bspoke.FeedGetHome_Output{Feed: items}
		if cursor != "" {
			out.Cursor = &cursor
		}
		writeJSON(w, http.StatusOK, out)
	}
}

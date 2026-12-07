package groups

import (
	"context"
	"crypto/sha256"
	"encoding/base32"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"
	"github.com/rivo/uniseg"
	"golang.org/x/text/unicode/norm"

	"github.com/adhurjaty/bspoke/backend/internal/chat"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

const topicNSID = "social.bspoke.group.topic"

// CreateTopic pins a topic in the group: the group's account writes the
// topic record (key = slug), then the backend keeps a copy. Pinning a slug
// that's already pinned returns the existing topic. Any member may.
func (s *Service) CreateTopic(ctx context.Context, caller syntax.DID, space, name string) (*bspoke.GroupDefs_TopicView, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 640 || uniseg.GraphemeClusterCount(name) > 64 {
		return nil, fmt.Errorf("%w: a topic name is 1 to 64 characters", ErrInvalid)
	}
	g, err := s.memberGroup(ctx, caller, space)
	if err != nil {
		return nil, err
	}
	slug := Slug(name)
	if slug == chat.DefaultTopic {
		return &bspoke.GroupDefs_TopicView{Slug: slug, Name: slug, Pinned: true}, nil
	}
	var existing string
	err = s.DB.QueryRow(ctx, `SELECT name FROM topics WHERE group_id = $1 AND slug = $2`, g.id, slug).Scan(&existing)
	if err == nil {
		return &bspoke.GroupDefs_TopicView{Slug: slug, Name: existing, Pinned: true}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	var position int64
	if err := s.DB.QueryRow(ctx, `SELECT COALESCE(max(position) + 1, 0) FROM topics WHERE group_id = $1`, g.id).Scan(&position); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	sess, err := s.accountSession(ctx, g)
	if err != nil {
		return nil, fmt.Errorf("group account sign-in: %w", err)
	}
	record := bspoke.GroupTopic{LexiconTypeID: topicNSID, Name: name, Position: position, CreatedAt: now.Format(datetimeLayout)}
	if err := s.PDS.PutRecord(ctx, sess, space, topicNSID, slug, &record); err != nil {
		return nil, fmt.Errorf("topic record: %w", err)
	}
	if _, err := s.DB.Exec(ctx, `
		INSERT INTO topics (group_id, slug, name, position, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (group_id, slug) DO NOTHING`, g.id, slug, name, position, caller.String(), now); err != nil {
		return nil, err
	}
	return &bspoke.GroupDefs_TopicView{Slug: slug, Name: name, Pinned: true}, nil
}

// Slug turns a topic name into its record key: lowercase letters and digits
// (accents dropped), other runs become "-", at most 64 characters. A name
// with no Latin letters or digits gets one made from a hash of the name, so
// creating it again (a retry) finds the same topic.
func Slug(name string) string {
	var b strings.Builder
	dash := false
	for _, r := range norm.NFKD.String(strings.ToLower(name)) {
		switch {
		case unicode.Is(unicode.Mn, r):
			continue // combining accent
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			if dash && b.Len() > 0 {
				b.WriteByte('-')
			}
			b.WriteRune(r)
			dash = false
		default:
			dash = true
		}
	}
	slug := strings.TrimRight(b.String(), "-")
	if len(slug) > 64 {
		slug = strings.TrimRight(slug[:64], "-")
	}
	if slug == "" {
		sum := sha256.Sum256([]byte(norm.NFC.String(strings.ToLower(name))))
		return "t-" + strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(sum[:10]))
	}
	return slug
}

// topics returns each group's channel list (see groupView.topics), keyed by
// group ID.
func (s *Service) topics(ctx context.Context, groups map[string]string) (map[string][]*bspoke.GroupDefs_TopicView, error) {
	ids := make([]string, 0, len(groups))
	spaces := make([]string, 0, len(groups))
	bySpace := map[string]string{}
	for id, space := range groups {
		ids = append(ids, id)
		spaces = append(spaces, space)
		bySpace[space] = id
	}
	type entry struct {
		view     *bspoke.GroupDefs_TopicView
		position int
		last     time.Time
	}
	all := map[string]map[string]*entry{} // group -> slug -> entry
	for id := range groups {
		all[id] = map[string]*entry{chat.DefaultTopic: {view: &bspoke.GroupDefs_TopicView{Slug: chat.DefaultTopic, Name: chat.DefaultTopic, Pinned: true}, position: -1}}
	}
	rows, err := s.DB.Query(ctx, `SELECT group_id, slug, name, position FROM topics WHERE group_id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, slug, name string
		var pos int
		if err := rows.Scan(&id, &slug, &name, &pos); err != nil {
			return nil, err
		}
		all[id][slug] = &entry{view: &bspoke.GroupDefs_TopicView{Slug: slug, Name: name, Pinned: true}, position: pos}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows, err = s.DB.Query(ctx, `
		SELECT space, topic, max(sent_at) FROM messages
		WHERE space = ANY($1) AND deleted_at IS NULL AND taken_down_at IS NULL GROUP BY space, topic`, spaces)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var space, slug string
		var last time.Time
		if err := rows.Scan(&space, &slug, &last); err != nil {
			return nil, err
		}
		id := bySpace[space]
		e := all[id][slug]
		if e == nil {
			e = &entry{view: &bspoke.GroupDefs_TopicView{Slug: slug, Name: slug}}
			all[id][slug] = e
		}
		e.last = last
		at := last.UTC().Format(datetimeLayout)
		e.view.LastMessageAt = &at
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := map[string][]*bspoke.GroupDefs_TopicView{}
	for id, entries := range all {
		list := make([]*entry, 0, len(entries))
		for _, e := range entries {
			list = append(list, e)
		}
		sort.Slice(list, func(i, j int) bool {
			a, b := list[i], list[j]
			if a.view.Pinned != b.view.Pinned {
				return a.view.Pinned
			}
			if a.view.Pinned {
				return a.position < b.position
			}
			if !a.last.Equal(b.last) {
				return a.last.After(b.last)
			}
			return a.view.Slug < b.view.Slug
		})
		for _, e := range list {
			out[id] = append(out[id], e.view)
		}
	}
	return out, nil
}

func (s *Service) createTopic(w http.ResponseWriter, r *http.Request) {
	var in bspoke.GroupCreateTopic_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	t, err := s.CreateTopic(r.Context(), caller, in.Space, in.Name)
	switch {
	case errors.Is(err, ErrGroupNotFound):
		writeError(w, http.StatusNotFound, "GroupNotFound", err.Error())
	case errors.Is(err, ErrInvalid):
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
	case err != nil:
		slog.ErrorContext(r.Context(), "createTopic failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't add the topic")
	default:
		writeJSON(w, http.StatusOK, t)
	}
}

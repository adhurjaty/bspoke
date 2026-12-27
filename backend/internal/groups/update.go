package groups

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/bluesky-social/indigo/atproto/syntax"
	lexutil "github.com/bluesky-social/indigo/lex/util"
	"github.com/ipfs/go-cid"

	"github.com/adhurjaty/bspoke/backend/internal/pds"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Update changes a group's or subgroup's name and description; only its
// owner may. The PDS records come first and are overwritten whole, so a
// failure is fixed by retrying; the row, which the feed, pushes and
// getGroups read, is written last.
func (s *Service) Update(ctx context.Context, caller syntax.DID, space, name, description string) (*bspoke.GroupDefs_GroupView, error) {
	name, description = strings.TrimSpace(name), strings.TrimSpace(description)
	if err := validateProfile(name, description); err != nil {
		return nil, err
	}
	g, err := s.memberGroup(ctx, caller, space)
	if err != nil {
		return nil, err
	}
	if g.owner != caller.String() {
		return nil, ErrNotOwner
	}
	var desc *string
	if description != "" {
		desc = &description
	}
	sess, err := s.accountSession(ctx, g)
	if err != nil {
		return nil, fmt.Errorf("group account sign-in: %w", err)
	}
	g.name, g.description = name, desc
	parent, err := s.writeProfile(ctx, sess, g, true)
	if err != nil {
		return nil, err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE groups SET name = $2, description = $3 WHERE id = $1`, g.id, name, desc); err != nil {
		return nil, err
	}
	return s.ownerView(ctx, g, parent)
}

// writeProfile rewrites the group's profile record from g (name,
// description, place in the tree and icon), and with listing the entry of a
// listed subgroup in its parent. It returns the parent, for a subgroup.
func (s *Service) writeProfile(ctx context.Context, sess *pds.Session, g *row, listing bool) (*row, error) {
	created := g.createdAt.UTC().Format(datetimeLayout)
	profile := bspoke.GroupProfile{LexiconTypeID: profileNSID, Name: g.name, Description: g.description, CreatedAt: created}
	if g.icon != nil {
		c, err := cid.Decode(g.icon.cid)
		if err != nil {
			return nil, fmt.Errorf("icon cid: %w", err)
		}
		profile.Icon = &lexutil.LexBlob{Ref: lexutil.LexLink(c), MimeType: g.icon.mime, Size: g.icon.size}
	}
	var parent *row
	if g.parent != nil {
		var err error
		if parent, err = s.load(ctx, `WHERE id = $1`, *g.parent); err != nil {
			return nil, err
		}
		profile.Parent = parent.space
		if g.secret {
			profile.Secret = &g.secret
		}
	}
	if err := s.PDS.PutRecord(ctx, sess, *g.space, profileNSID, "self", &profile); err != nil {
		return nil, fmt.Errorf("profile: %w", err)
	}
	if listing && parent != nil && !g.secret {
		entry := bspoke.GroupSubgroup{LexiconTypeID: subgroupNSID, Space: *g.space, Name: g.name, CreatedAt: created}
		if err := s.PDS.PutRecord(ctx, sess, *parent.space, subgroupNSID, g.id, &entry); err != nil {
			return nil, fmt.Errorf("subgroup record: %w", err)
		}
	}
	return parent, nil
}

// ownerView is the group as its owner, a member, sees it after a change.
func (s *Service) ownerView(ctx context.Context, g, parent *row) (*bspoke.GroupDefs_GroupView, error) {
	v := view(g)
	if parent != nil {
		member := true
		v.ViewerIsMember, v.Parent = &member, parent.space
	}
	return v, s.countMembers(ctx, g.id, v)
}

// countMembers sets v's memberCount from the group's current members.
func (s *Service) countMembers(ctx context.Context, id string, v *bspoke.GroupDefs_GroupView) error {
	var n int64
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM group_members WHERE group_id = $1 AND left_at IS NULL`, id).Scan(&n); err != nil {
		return err
	}
	v.MemberCount = &n
	return nil
}

func (s *Service) updateGroup(w http.ResponseWriter, r *http.Request) {
	var in bspoke.GroupUpdateGroup_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	desc := ""
	if in.Description != nil {
		desc = *in.Description
	}
	caller, _ := serviceauth.DID(r.Context())
	g, err := s.Update(r.Context(), caller, in.Space, in.Name, desc)
	switch {
	case errors.Is(err, ErrInvalid):
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
	case errors.Is(err, ErrGroupNotFound):
		writeError(w, http.StatusNotFound, "GroupNotFound", err.Error())
	case errors.Is(err, ErrNotOwner):
		writeError(w, http.StatusForbidden, "NotGroupOwner", "only the group's owner can change it")
	case err != nil:
		slog.ErrorContext(r.Context(), "updateGroup failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't save the group; try again")
	default:
		slog.InfoContext(r.Context(), "updated group", "group", in.Space, "by", caller)
		writeJSON(w, http.StatusOK, g)
	}
}

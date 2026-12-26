package groups

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"

	"github.com/adhurjaty/bspoke/backend/internal/pds"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

const subgroupNSID = "social.bspoke.group.subgroup"

// ErrNotParentMember: a chosen member isn't in the parent group.
var ErrNotParentMember = errors.New("everyone in a subgroup must be a member of its group")

// SubgroupInput is a createSubgroup request.
type SubgroupInput struct {
	Parent, Name, Description, ClientKey string
	Members                              []string // besides the caller
	Secret                               bool
}

// CreateSubgroup creates a subgroup of a top-level group the caller is in,
// or finishes the one a previous call with the same client key started.
// Its space lives under the parent's account; its members are the caller
// and the chosen members of the parent.
func (s *Service) CreateSubgroup(ctx context.Context, caller syntax.DID, in SubgroupInput) (*bspoke.GroupDefs_GroupView, error) {
	in.Name, in.Description = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if err := validate(CreateInput{Name: in.Name, Description: in.Description, ClientKey: in.ClientKey}); err != nil {
		return nil, err
	}
	if len(in.Members) > 100 {
		return nil, fmt.Errorf("%w: at most 100 members", ErrInvalid)
	}
	parent, err := s.memberGroup(ctx, caller, in.Parent)
	if err != nil {
		return nil, err
	}
	if parent.parent != nil {
		return nil, fmt.Errorf("%w: subgroups can't have subgroups", ErrInvalid)
	}
	members := []string{caller.String()}
	for _, m := range in.Members {
		if _, err := syntax.ParseDID(m); err != nil {
			return nil, fmt.Errorf("%w: members must be DIDs", ErrInvalid)
		}
		if !slices.Contains(members, m) {
			members = append(members, m)
		}
	}
	var current int
	if err := s.DB.QueryRow(ctx, `
		SELECT count(*) FROM group_members WHERE group_id = $1 AND did = ANY($2) AND left_at IS NULL`,
		parent.id, members).Scan(&current); err != nil {
		return nil, err
	}
	if current != len(members) {
		return nil, ErrNotParentMember
	}

	var desc *string
	if in.Description != "" {
		desc = &in.Description
	}
	id := syntax.NewTIDNow(0).String()
	space := fmt.Sprintf("at:space/%s/%s/%s", *parent.authority, spaceType, id)
	if _, err := s.DB.Exec(ctx, `
		INSERT INTO groups (id, owner_did, client_key, name, description, authority_did, space_uri, parent_id, secret)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		ON CONFLICT (owner_did, client_key) DO NOTHING`,
		id, caller.String(), in.ClientKey, in.Name, desc, *parent.authority, space, parent.id, in.Secret); err != nil {
		return nil, err
	}
	g, err := s.load(ctx, `WHERE owner_did = $1 AND client_key = $2`, caller.String(), in.ClientKey)
	if err != nil {
		return nil, err
	}
	if g.parent == nil || *g.parent != parent.id {
		return nil, fmt.Errorf("%w: clientKey was already used for another group", ErrInvalid)
	}
	if g.status != "ready" {
		if err := s.provisionSubgroup(ctx, g, parent, members); err != nil {
			return nil, fmt.Errorf("creating subgroup %s: %w", g.id, err)
		}
	}
	v := view(g)
	member := true
	v.ViewerIsMember, v.Parent = &member, parent.space
	return v, s.countMembers(ctx, g.id, v)
}

// provisionSubgroup runs every creation step; each is safe to repeat, so a
// retry picks up where a failure stopped.
func (s *Service) provisionSubgroup(ctx context.Context, g, parent *row, members []string) error {
	sess, err := s.accountSession(ctx, g)
	if err != nil {
		return fmt.Errorf("group account sign-in: %w", err)
	}
	if _, err := s.PDS.CreateSpace(ctx, sess, spaceType, g.id); err != nil && !pds.IsError(err, "SpaceAlreadyExists") {
		return fmt.Errorf("space: %w", err)
	}
	created := g.createdAt.UTC().Format(datetimeLayout)
	profile := bspoke.GroupProfile{LexiconTypeID: profileNSID, Name: g.name, Description: g.description, Parent: parent.space, CreatedAt: created}
	if g.secret {
		profile.Secret = &g.secret
	}
	if err := s.PDS.PutRecord(ctx, sess, *g.space, profileNSID, "self", &profile); err != nil {
		return fmt.Errorf("profile: %w", err)
	}
	grants := make([]pds.Member, len(members))
	for i, m := range members {
		grants[i] = pds.Member{DID: m, Read: true, Write: true}
	}
	if err := s.PDS.PutMembers(ctx, sess, *g.space, grants); err != nil {
		return fmt.Errorf("members: %w", err)
	}
	for _, m := range members {
		rec := bspoke.GroupMember{LexiconTypeID: memberNSID, Subject: m, JoinedAt: created}
		if m != g.owner {
			rec.InvitedBy = &g.owner
		}
		if err := s.PDS.PutRecord(ctx, sess, *g.space, memberNSID, m, &rec); err != nil {
			return fmt.Errorf("member record: %w", err)
		}
	}
	if !g.secret {
		listing := bspoke.GroupSubgroup{LexiconTypeID: subgroupNSID, Space: *g.space, Name: g.name, CreatedAt: created}
		if err := s.PDS.PutRecord(ctx, sess, *parent.space, subgroupNSID, g.id, &listing); err != nil {
			return fmt.Errorf("subgroup record: %w", err)
		}
	}
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		for _, m := range members {
			var by *string
			if m != g.owner {
				by = &g.owner
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO group_members (group_id, did, joined_at, invited_by) VALUES ($1, $2, $3, $4)
				ON CONFLICT (group_id, did) WHERE left_at IS NULL DO NOTHING`, g.id, m, g.createdAt, by); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE groups SET status = 'ready' WHERE id = $1`, g.id)
		g.status = "ready"
		return err
	})
	if err == nil {
		s.spaceChanged(*g.space)
	}
	return err
}

// removeFromSubgroups takes did out of every subgroup of the group whose
// membership they just lost.
func (s *Service) removeFromSubgroups(ctx context.Context, parentID, did, removedBy string) error {
	rows, err := s.DB.Query(ctx, `
		SELECT `+prefixed("g")+` FROM groups g JOIN group_members m ON m.group_id = g.id
		WHERE g.parent_id = $1 AND m.did = $2 AND m.left_at IS NULL`, parentID, did)
	if err != nil {
		return err
	}
	subs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (*row, error) {
		var g row
		return &g, scanRow(r, &g)
	})
	if err != nil {
		return err
	}
	for _, g := range subs {
		if err := s.remove(ctx, g, did, removedBy); err != nil {
			return fmt.Errorf("subgroup %s: %w", g.id, err)
		}
	}
	return nil
}

func (s *Service) createSubgroup(w http.ResponseWriter, r *http.Request) {
	var in bspoke.GroupCreateSubgroup_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	si := SubgroupInput{Parent: in.Parent, Name: in.Name, ClientKey: in.ClientKey, Members: in.Members}
	if in.Description != nil {
		si.Description = *in.Description
	}
	if in.Secret != nil {
		si.Secret = *in.Secret
	}
	caller, _ := serviceauth.DID(r.Context())
	g, err := s.CreateSubgroup(r.Context(), caller, si)
	switch {
	case errors.Is(err, ErrGroupNotFound):
		writeError(w, http.StatusNotFound, "GroupNotFound", err.Error())
	case errors.Is(err, ErrNotParentMember):
		writeError(w, http.StatusBadRequest, "NotParentMember", err.Error())
	case errors.Is(err, ErrInvalid):
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
	case err != nil:
		slog.ErrorContext(r.Context(), "createSubgroup failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't create the subgroup; retry with the same clientKey")
	default:
		writeJSON(w, http.StatusOK, g)
	}
}

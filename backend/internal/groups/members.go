package groups

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

var (
	// ErrOwnerCannotLeave: v1 groups have no other admins, so the owner stays.
	ErrOwnerCannotLeave = errors.New("the group's owner can't leave it")
	// ErrMemberNotFound: the account to remove isn't a current member.
	ErrMemberNotFound = errors.New("not a member of this group")
)

// memberGroup loads a ready group that caller currently belongs to.
func (s *Service) memberGroup(ctx context.Context, caller syntax.DID, space string) (*row, error) {
	g, err := s.load(ctx, `
		WHERE space_uri = $1 AND status = 'ready' AND EXISTS (
			SELECT 1 FROM group_members m WHERE m.group_id = groups.id AND m.did = $2 AND m.left_at IS NULL)`,
		space, caller.String())
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrGroupNotFound
	}
	return g, err
}

// Members lists a group's current members, owner first, then by join time.
func (s *Service) Members(ctx context.Context, caller syntax.DID, space string) ([]*bspoke.GroupDefs_MemberView, error) {
	g, err := s.memberGroup(ctx, caller, space)
	if err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, `
		SELECT did, joined_at FROM group_members
		WHERE group_id = $1 AND left_at IS NULL
		ORDER BY did = $2 DESC, joined_at, did`, g.id, g.owner)
	if err != nil {
		return nil, err
	}
	out := []*bspoke.GroupDefs_MemberView{}
	for rows.Next() {
		var did string
		var joined time.Time
		if err := rows.Scan(&did, &joined); err != nil {
			return nil, err
		}
		v := &bspoke.GroupDefs_MemberView{Did: did, JoinedAt: joined.UTC().Format(datetimeLayout)}
		if did == g.owner {
			owner := true
			v.IsOwner = &owner
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if s.Handles != nil {
		for _, v := range out {
			if h := s.Handles.Handle(ctx, syntax.DID(v.Did)); h != "" {
				v.Handle = &h
			}
		}
	}
	return out, nil
}

// Leave removes caller from a group.
func (s *Service) Leave(ctx context.Context, caller syntax.DID, space string) error {
	g, err := s.memberGroup(ctx, caller, space)
	if err != nil {
		return err
	}
	if g.owner == caller.String() {
		return ErrOwnerCannotLeave
	}
	return s.remove(ctx, g, caller.String(), "")
}

// Remove removes member from a group; only the owner may.
func (s *Service) Remove(ctx context.Context, caller syntax.DID, space string, member syntax.DID) error {
	g, err := s.memberGroup(ctx, caller, space)
	if err != nil {
		return err
	}
	if g.owner != caller.String() {
		return ErrNotOwner
	}
	if member.String() == g.owner {
		return ErrOwnerCannotLeave
	}
	var current bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1 AND did = $2 AND left_at IS NULL)`,
		g.id, member.String()).Scan(&current); err != nil {
		return err
	}
	if !current {
		return ErrMemberNotFound
	}
	return s.remove(ctx, g, member.String(), caller.String())
}

// remove takes did out of the group's space and ends their membership
// period. The PDS steps come first and are safe to repeat (removeMembers
// ignores non-members; deleting a missing record succeeds), so a failure is
// fixed by retrying. Only removeMembers, not removeWriter (spike S4).
// Losing a top-level group also takes did out of its subgroups.
func (s *Service) remove(ctx context.Context, g *row, did, removedBy string) error {
	sess, err := s.accountSession(ctx, g)
	if err != nil {
		return fmt.Errorf("group account sign-in: %w", err)
	}
	if err := s.PDS.RemoveMembers(ctx, sess, *g.space, []string{did}); err != nil {
		return fmt.Errorf("remove member: %w", err)
	}
	if err := s.PDS.DeleteRecord(ctx, sess, *g.space, memberNSID, did); err != nil {
		return fmt.Errorf("member record: %w", err)
	}
	var by *string
	if removedBy != "" {
		by = &removedBy
	}
	if _, err := s.DB.Exec(ctx, `
		UPDATE group_members SET left_at = now(), removed_by = $3
		WHERE group_id = $1 AND did = $2 AND left_at IS NULL`, g.id, did, by); err != nil {
		return err
	}
	if g.parent == nil {
		return s.removeFromSubgroups(ctx, g.id, did, removedBy)
	}
	return nil
}

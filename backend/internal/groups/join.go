package groups

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"

	"github.com/adhurjaty/bspoke/backend/internal/pds"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Join adds caller to the group an invite code belongs to. Already being a
// member is not an error: the group is returned unchanged.
//
// The PDS steps come first and are each safe to repeat (putMembers adds
// without touching other members, putRecord overwrites), so a failure part
// way through is fixed by retrying, and the membership row is only written
// once the caller can actually use the space.
func (s *Service) Join(ctx context.Context, caller syntax.DID, code string) (*bspoke.GroupDefs_GroupView, error) {
	if !validCode(code) {
		return nil, ErrInvalidInvite
	}
	var g row
	var invitedBy string
	var gen int
	err := s.DB.QueryRow(ctx, `
		SELECT g.id, g.owner_did, g.name, g.description, g.authority_did, g.space_uri, g.status, g.created_at, i.created_by, i.generation
		FROM invites i JOIN groups g ON g.id = i.group_id
		WHERE i.code_hash = $1 AND i.revoked_at IS NULL AND g.status = 'ready'`, hashCode(code)).
		Scan(&g.id, &g.owner, &g.name, &g.description, &g.authority, &g.space, &g.status, &g.createdAt, &invitedBy, &gen)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrInvalidInvite
	}
	if err != nil {
		return nil, err
	}

	var member bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1 AND did = $2 AND left_at IS NULL)`,
		g.id, caller.String()).Scan(&member); err != nil {
		return nil, err
	}
	if member {
		v := view(&g)
		return v, s.countMembers(ctx, g.id, v)
	}

	sess, err := s.accountSession(ctx, &g)
	if err != nil {
		return nil, fmt.Errorf("group account sign-in: %w", err)
	}
	if err := s.PDS.PutMembers(ctx, sess, *g.space, []pds.Member{{DID: caller.String(), Read: true, Write: true}}); err != nil {
		return nil, fmt.Errorf("members: %w", err)
	}
	joined := time.Now().UTC()
	record := bspoke.GroupMember{LexiconTypeID: memberNSID, Subject: caller.String(), InvitedBy: &invitedBy, JoinedAt: joined.Format(datetimeLayout)}
	if err := s.PDS.PutRecord(ctx, sess, *g.space, memberNSID, caller.String(), &record); err != nil {
		return nil, fmt.Errorf("member record: %w", err)
	}

	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			INSERT INTO group_members (group_id, did, joined_at, invited_by) VALUES ($1, $2, $3, $4)
			ON CONFLICT (group_id, did) WHERE left_at IS NULL DO NOTHING`, g.id, caller.String(), joined, invitedBy)
		if err != nil || tag.RowsAffected() == 0 {
			return err // a concurrent join of the same caller won; nothing to count
		}
		_, err = tx.Exec(ctx, `UPDATE invites SET use_count = use_count + 1 WHERE group_id = $1 AND generation = $2`, g.id, gen)
		return err
	})
	if err != nil {
		return nil, err
	}
	s.spaceChanged(*g.space)
	v := view(&g)
	return v, s.countMembers(ctx, g.id, v)
}

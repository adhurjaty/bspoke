package groups

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strconv"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

var (
	// ErrGroupNotFound: no such group, or the caller isn't a member.
	ErrGroupNotFound = errors.New("group not found")
	// ErrNotOwner: the caller is a member but not the owner.
	ErrNotOwner = errors.New("only the group's owner can do this")
	// ErrInvalidInvite: the code is unknown or its link was reset.
	ErrInvalidInvite = errors.New("invalid invite")
)

// InviteLink returns the group's current invite link, creating it on first
// use. With reset, the current link is revoked and a new one returned.
// Only the owner may call it.
func (s *Service) InviteLink(ctx context.Context, caller syntax.DID, space string, reset bool) (*bspoke.GroupDefs_InviteLink, error) {
	var link *bspoke.GroupDefs_InviteLink
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		// Locking the group serializes get and reset, so there's never more
		// than one active link (the partial unique index backs this up).
		var id, owner string
		err := tx.QueryRow(ctx, `
			SELECT g.id, g.owner_did FROM groups g
			JOIN group_members m ON m.group_id = g.id AND m.did = $2 AND m.left_at IS NULL
			WHERE g.space_uri = $1 AND g.status = 'ready' AND g.parent_id IS NULL
			FOR UPDATE OF g`, space, caller.String()).Scan(&id, &owner)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrGroupNotFound
		}
		if err != nil {
			return err
		}
		if owner != caller.String() {
			return ErrNotOwner
		}
		if reset {
			if _, err := tx.Exec(ctx, `UPDATE invites SET revoked_at = now() WHERE group_id = $1 AND revoked_at IS NULL`, id); err != nil {
				return err
			}
		}
		var gen int
		var created time.Time
		err = tx.QueryRow(ctx, `SELECT generation, created_at FROM invites WHERE group_id = $1 AND revoked_at IS NULL`, id).Scan(&gen, &created)
		if errors.Is(err, pgx.ErrNoRows) {
			// The group lock makes MAX+1 safe.
			if err = tx.QueryRow(ctx, `SELECT COALESCE(MAX(generation), 0) + 1 FROM invites WHERE group_id = $1`, id).Scan(&gen); err != nil {
				return err
			}
			err = tx.QueryRow(ctx, `
				INSERT INTO invites (group_id, generation, code_hash, created_by) VALUES ($1, $2, $3, $4)
				RETURNING created_at`, id, gen, hashCode(s.inviteCode(id, gen)), caller.String()).Scan(&created)
		}
		if err != nil {
			return err
		}
		link = &bspoke.GroupDefs_InviteLink{Url: s.InviteBaseURL + s.inviteCode(id, gen), CreatedAt: created.UTC().Format(datetimeLayout)}
		return nil
	})
	return link, err
}

// InvitePreview returns the name of the group an invite code belongs to.
func (s *Service) InvitePreview(ctx context.Context, code string) (string, error) {
	if !validCode(code) {
		return "", ErrInvalidInvite
	}
	g, err := s.resolveInvite(ctx, code)
	if err != nil {
		return "", err
	}
	return g.name, nil
}

// ValidInvite reports whether code is an active invite (for the sign-up gate).
func (s *Service) ValidInvite(ctx context.Context, code string) (bool, error) {
	_, err := s.InvitePreview(ctx, code)
	if errors.Is(err, ErrInvalidInvite) {
		return false, nil
	}
	return err == nil, err
}

// validCode reports whether code has the shape inviteCode produces, so
// junk is turned away before the database.
func validCode(code string) bool {
	if len(code) != 22 {
		return false
	}
	_, err := base64.RawURLEncoding.DecodeString(code)
	return err == nil
}

// resolveInvite returns the group an active invite code belongs to.
func (s *Service) resolveInvite(ctx context.Context, code string) (*row, error) {
	g, err := s.load(ctx, `
		WHERE status = 'ready' AND id = (
			SELECT group_id FROM invites WHERE code_hash = $1 AND revoked_at IS NULL)`, hashCode(code))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrInvalidInvite
	}
	return g, err
}

// inviteCode derives a group's invite code for one generation: 128 bits,
// base64url (22 characters).
func (s *Service) inviteCode(groupID string, generation int) string {
	m := hmac.New(sha256.New, s.Secret)
	m.Write([]byte("invite:" + groupID + ":" + strconv.Itoa(generation)))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil)[:16])
}

func hashCode(code string) []byte {
	h := sha256.Sum256([]byte(code))
	return h[:]
}

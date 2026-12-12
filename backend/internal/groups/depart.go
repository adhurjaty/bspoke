package groups

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5"
)

// Depart takes did out of every group for account deletion (M5-D4). Each
// group did owns goes to the member who joined it earliest, or is deleted
// if nobody else is in it; then did leaves every group still holding them.
// Every step is safe to repeat, so a retry after a failure finishes the job.
// Membership rows stay (with left_at set): the caller decides what else of
// did's goes.
func (s *Service) Depart(ctx context.Context, did string) error {
	// Top-level groups first: deleting one takes its subgroups with it.
	for {
		g, err := s.load(ctx, `WHERE owner_did = $1 ORDER BY parent_id IS NOT NULL, created_at, id LIMIT 1`, did)
		if errors.Is(err, pgx.ErrNoRows) {
			break
		}
		if err != nil {
			return err
		}
		if err := s.handOver(ctx, g, did); err != nil {
			return fmt.Errorf("group %s: %w", g.id, err)
		}
	}
	// remove takes did out of a top-level group's subgroups too.
	for {
		g, err := s.load(ctx, `
			WHERE status = 'ready' AND EXISTS (
				SELECT 1 FROM group_members m WHERE m.group_id = groups.id AND m.did = $1 AND m.left_at IS NULL)
			ORDER BY parent_id IS NOT NULL, created_at, id LIMIT 1`, did)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := s.remove(ctx, g, did, ""); err != nil {
			return fmt.Errorf("group %s: %w", g.id, err)
		}
	}
}

// handOver gives g to its earliest-joined other member, or deletes it.
func (s *Service) handOver(ctx context.Context, g *row, did string) error {
	var next string
	err := s.DB.QueryRow(ctx, `
		SELECT did FROM group_members WHERE group_id = $1 AND did <> $2 AND left_at IS NULL
		ORDER BY joined_at, did LIMIT 1`, g.id, did).Scan(&next)
	if errors.Is(err, pgx.ErrNoRows) {
		return s.deleteGroup(ctx, g)
	}
	if err != nil {
		return err
	}
	// The client key only lets the creator retry createGroup; a fresh one
	// can't collide with a key the new owner used.
	if _, err := s.DB.Exec(ctx, `UPDATE groups SET owner_did = $2, client_key = 'handover:' || id WHERE id = $1`, g.id, next); err != nil {
		return err
	}
	slog.InfoContext(ctx, "group handed over", "group", g.id, "from", did, "to", next)
	return nil
}

// deleteGroup deletes g's spaces on the PDS (and a top-level group's
// account), then everything bspoke stores for it.
func (s *Service) deleteGroup(ctx context.Context, g *row) error {
	var spaces []string
	if g.space != nil {
		spaces = append(spaces, *g.space)
	}
	if g.parent == nil {
		rows, err := s.DB.Query(ctx, `SELECT space_uri FROM groups WHERE parent_id = $1 AND space_uri IS NOT NULL`, g.id)
		if err != nil {
			return err
		}
		subs, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		spaces = append(subs, spaces...)
	}
	if g.authority != nil {
		// A retry after the account went skips the PDS steps.
		exists, err := s.PDS.AccountExists(ctx, *g.authority)
		if err != nil {
			return fmt.Errorf("group account: %w", err)
		}
		if exists {
			if err := s.deleteSpaces(ctx, g, spaces); err != nil {
				return err
			}
		}
	}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM messages WHERE space = ANY($1)`, spaces); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM reactions WHERE space = ANY($1)`, spaces); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM reconcile_writers WHERE space = ANY($1)`, spaces); err != nil {
			return err
		}
		// Subgroups, members, invites, topics and reports cascade.
		_, err := tx.Exec(ctx, `DELETE FROM groups WHERE id = $1`, g.id)
		return err
	})
	if err == nil {
		slog.InfoContext(ctx, "group deleted: no members left", "group", g.id)
	}
	return err
}

func (s *Service) deleteSpaces(ctx context.Context, g *row, spaces []string) error {
	sess, err := s.accountSession(ctx, g)
	if err != nil {
		return fmt.Errorf("group account sign-in: %w", err)
	}
	for _, sp := range spaces {
		if err := s.PDS.DeleteSpace(ctx, sess, sp); err != nil {
			return fmt.Errorf("delete space %s: %w", sp, err)
		}
	}
	if g.parent != nil {
		// A subgroup: its listing in the parent's space goes too (secret
		// ones have none; deleting a missing record succeeds).
		var parentSpace *string
		if err := s.DB.QueryRow(ctx, `SELECT space_uri FROM groups WHERE id = $1`, *g.parent).Scan(&parentSpace); err != nil {
			return err
		}
		if parentSpace != nil {
			if err := s.PDS.DeleteRecord(ctx, sess, *parentSpace, subgroupNSID, g.id); err != nil {
				return fmt.Errorf("subgroup record: %w", err)
			}
		}
		return nil
	}
	if err := s.PDS.DeleteAccount(ctx, *g.authority); err != nil {
		return fmt.Errorf("delete group account: %w", err)
	}
	return nil
}

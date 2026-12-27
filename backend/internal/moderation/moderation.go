// Package moderation serves reports, owner takedowns and blocks (M4 T4 to
// T6).
//
// A takedown hides a message in bspoke for everyone (decision M4-D2): an
// owner can't delete a record in a member's repo, so the record stays at
// its source and every bspoke read path skips it (chat.shown). A block is
// private to the blocker and hides the blocked account's messages from
// them only (chat.visibleTo, the live hub and the push sender).
//
// Moderators (the app's developer) can review and act on reports in any
// group, member or not, and hear about each new one: App Store guideline
// 1.2 asks the developer to act on reports within 24 hours.
package moderation

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rivo/uniseg"

	"github.com/adhurjaty/bspoke/backend/internal/profiles"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

const datetimeLayout = "2006-01-02T15:04:05.000Z"

var (
	// ErrGroupNotFound: no such group, or the caller isn't a current member.
	ErrGroupNotFound = errors.New("group not found")
	// ErrNotOwner: the caller is a member but not the group's owner.
	ErrNotOwner = errors.New("only the group's owner can do this")
	// ErrMessageNotFound: no such message shown in this group.
	ErrMessageNotFound = errors.New("message not found")
	// ErrSelf: reporting your own message, or blocking yourself.
	ErrSelf = errors.New("not allowed on your own account")
	// ErrInvalid wraps bad parameters.
	ErrInvalid = errors.New("invalid request")
)

// Views hydrates messages (chat.Service). View returns nil for a message
// that isn't shown.
type Views interface {
	View(ctx context.Context, uri string) (*bspoke.ChatDefs_MessageView, error)
}

// Handles resolves DIDs to verified handles ("" when one doesn't verify).
type Handles interface {
	Handle(ctx context.Context, did syntax.DID) string
}

// Service is the moderation backend.
type Service struct {
	DB      *pgxpool.Pool
	Views   Views
	Handles Handles // nil leaves handles out
	// Profiles adds reporters' aliases (M8-D5); nil leaves them out.
	Profiles *profiles.Service
	// Hidden, if set, hears about each taken-down message (the live hub
	// sends members a delete).
	Hidden func(ctx context.Context, space, uri string)
	// Moderators may review and act on reports in any group.
	Moderators []string
	// Reported, if set, hears about each new report (the push sender
	// alerts the moderators).
	Reported func(ctx context.Context, n Notice)
}

// Notice describes a new report for the moderators.
type Notice struct {
	Space, Group, Reason, Text string
	// Images is the message's stored images (messages.images), so a notice
	// for a photo with no text can say what it holds.
	Images []byte
}

func (s *Service) moderator(caller syntax.DID) bool {
	return slices.Contains(s.Moderators, caller.String())
}

// group finds the caller's current group by space.
func (s *Service) group(ctx context.Context, caller syntax.DID, space string) (id, owner string, err error) {
	err = s.DB.QueryRow(ctx, `
		SELECT g.id, g.owner_did FROM groups g JOIN group_members m ON m.group_id = g.id AND m.left_at IS NULL
		WHERE g.space_uri = $1 AND g.status = 'ready' AND m.did = $2`, space, caller.String()).Scan(&id, &owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrGroupNotFound
	}
	return id, owner, err
}

// ownedGroup is group, for the owner or a moderator only.
func (s *Service) ownedGroup(ctx context.Context, caller syntax.DID, space string) (string, error) {
	if s.moderator(caller) {
		var id string
		err := s.DB.QueryRow(ctx, `SELECT id FROM groups WHERE space_uri = $1 AND status = 'ready'`, space).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", ErrGroupNotFound
		}
		return id, err
	}
	id, owner, err := s.group(ctx, caller, space)
	if err == nil && owner != caller.String() {
		err = ErrNotOwner
	}
	return id, err
}

// shownMessage returns the author of a message bspoke still shows in space.
func (s *Service) shownMessage(ctx context.Context, space, uri string) (string, error) {
	var author string
	err := s.DB.QueryRow(ctx, `
		SELECT author_did FROM messages
		WHERE uri = $1 AND space = $2 AND deleted_at IS NULL AND taken_down_at IS NULL`, uri, space).Scan(&author)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrMessageNotFound
	}
	return author, err
}

// Report is a createReport request.
type Report struct {
	Space, Message, Reason, Note string
}

// CreateReport files (or replaces) the caller's report on someone else's
// message for the group's owner.
func (s *Service) CreateReport(ctx context.Context, caller syntax.DID, r Report) error {
	switch r.Reason {
	case "spam", "harassment", "other":
	default:
		return fmt.Errorf("%w: reason must be spam, harassment or other", ErrInvalid)
	}
	r.Note = strings.TrimSpace(r.Note)
	if len(r.Note) > 3000 || !utf8.ValidString(r.Note) || uniseg.GraphemeClusterCount(r.Note) > 300 {
		return fmt.Errorf("%w: the note is limited to 300 characters", ErrInvalid)
	}
	groupID, _, err := s.group(ctx, caller, r.Space)
	if err != nil {
		return err
	}
	author, err := s.shownMessage(ctx, r.Space, r.Message)
	if err != nil {
		return err
	}
	if author == caller.String() {
		return ErrSelf
	}
	var note *string
	if r.Note != "" {
		note = &r.Note
	}
	_, err = s.DB.Exec(ctx, `
		INSERT INTO reports (id, group_id, message_uri, reporter_did, reason, note)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (message_uri, reporter_did) DO UPDATE SET
			reason = EXCLUDED.reason, note = EXCLUDED.note, created_at = now(),
			status = 'open', resolved_by = NULL, resolved_at = NULL`,
		syntax.NewTIDNow(0).String(), groupID, r.Message, caller.String(), r.Reason, note)
	if err != nil || s.Reported == nil {
		return err
	}
	n := Notice{Space: r.Space, Reason: r.Reason}
	if err := s.DB.QueryRow(ctx, `SELECT g.name, m.text, m.images FROM groups g, messages m WHERE g.id = $1 AND m.uri = $2`,
		groupID, r.Message).Scan(&n.Group, &n.Text, &n.Images); err != nil {
		return err
	}
	s.Reported(ctx, n)
	return nil
}

// Reports lists the group's open reports on messages still shown, newest
// first (owner or moderator).
func (s *Service) Reports(ctx context.Context, caller syntax.DID, space string) ([]*bspoke.ModerationDefs_ReportView, error) {
	groupID, err := s.ownedGroup(ctx, caller, space)
	if err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, `
		SELECT r.id, r.message_uri, r.reporter_did, r.reason, r.note, r.created_at,
		       EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = r.group_id AND gm.did = r.reporter_did AND gm.left_at IS NULL)
		FROM reports r WHERE r.group_id = $1 AND r.status = 'open'
		ORDER BY r.created_at DESC LIMIT 200`, groupID)
	if err != nil {
		return nil, err
	}
	type row struct {
		id, uri, reporter, reason string
		note                      *string
		at                        time.Time
		member                    bool
	}
	found, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (row, error) {
		var x row
		return x, r.Scan(&x.id, &x.uri, &x.reporter, &x.reason, &x.note, &x.at, &x.member)
	})
	if err != nil {
		return nil, err
	}
	out := []*bspoke.ModerationDefs_ReportView{}
	for _, x := range found {
		m, err := s.Views.View(ctx, x.uri)
		if err != nil {
			return nil, err
		}
		if m == nil {
			continue // deleted by its author since: nothing left to act on
		}
		reporter := &bspoke.ChatDefs_AuthorView{Did: x.reporter, IsMember: x.member}
		reporter.Handle = s.handle(ctx, x.reporter)
		if a := s.Profiles.Name(ctx, x.reporter); a != "" {
			reporter.DisplayName = &a
		}
		out = append(out, &bspoke.ModerationDefs_ReportView{
			Id: x.id, Reason: x.reason, Note: x.note, Reporter: reporter, Message: m,
			CreatedAt: x.at.UTC().Format(datetimeLayout),
		})
	}
	return out, nil
}

// DismissReports closes a message's open reports without acting on it.
func (s *Service) DismissReports(ctx context.Context, caller syntax.DID, space, uri string) error {
	groupID, err := s.ownedGroup(ctx, caller, space)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec(ctx, `
		UPDATE reports SET status = 'dismissed', resolved_by = $3, resolved_at = now()
		WHERE group_id = $1 AND message_uri = $2 AND status = 'open'`, groupID, uri, caller.String())
	return err
}

// Takedown hides a message in bspoke for everyone and closes its reports
// (owner or moderator). Taking down a message again is a no-op.
func (s *Service) Takedown(ctx context.Context, caller syntax.DID, space, uri string) error {
	groupID, err := s.ownedGroup(ctx, caller, space)
	if err != nil {
		return err
	}
	var hid bool
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var already *time.Time
		err := tx.QueryRow(ctx, `SELECT taken_down_at FROM messages WHERE uri = $1 AND space = $2 FOR UPDATE`, uri, space).Scan(&already)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrMessageNotFound
		}
		if err != nil || already != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE messages SET taken_down_at = now(), taken_down_by = $2 WHERE uri = $1`, uri, caller.String()); err != nil {
			return err
		}
		hid = true
		_, err = tx.Exec(ctx, `
			UPDATE reports SET status = 'takendown', resolved_by = $3, resolved_at = now()
			WHERE group_id = $1 AND message_uri = $2 AND status = 'open'`, groupID, uri, caller.String())
		return err
	})
	if err == nil && hid && s.Hidden != nil {
		s.Hidden(ctx, space, uri)
	}
	return err
}

// Block hides subject's messages from the caller.
func (s *Service) Block(ctx context.Context, caller syntax.DID, subject string) error {
	if _, err := syntax.ParseDID(subject); err != nil {
		return fmt.Errorf("%w: subject must be a DID", ErrInvalid)
	}
	if subject == caller.String() {
		return ErrSelf
	}
	_, err := s.DB.Exec(ctx, `INSERT INTO blocks (blocker_did, subject_did) VALUES ($1, $2) ON CONFLICT DO NOTHING`, caller.String(), subject)
	return err
}

// Unblock undoes a block (a no-op if there's none).
func (s *Service) Unblock(ctx context.Context, caller syntax.DID, subject string) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM blocks WHERE blocker_did = $1 AND subject_did = $2`, caller.String(), subject)
	return err
}

// Blocks lists the caller's blocks, most recent first.
func (s *Service) Blocks(ctx context.Context, caller syntax.DID) ([]*bspoke.ModerationDefs_BlockView, error) {
	rows, err := s.DB.Query(ctx, `SELECT subject_did, created_at FROM blocks WHERE blocker_did = $1 ORDER BY created_at DESC`, caller.String())
	if err != nil {
		return nil, err
	}
	out := []*bspoke.ModerationDefs_BlockView{}
	defer rows.Close()
	for rows.Next() {
		var did string
		var at time.Time
		if err := rows.Scan(&did, &at); err != nil {
			return nil, err
		}
		out = append(out, &bspoke.ModerationDefs_BlockView{
			Subject:   &bspoke.ModerationDefs_BlockedAccount{Did: did, Handle: s.handle(ctx, did)},
			CreatedAt: at.UTC().Format(datetimeLayout),
		})
	}
	return out, rows.Err()
}

func (s *Service) handle(ctx context.Context, did string) *string {
	if s.Handles == nil {
		return nil
	}
	if h := s.Handles.Handle(ctx, syntax.DID(did)); h != "" {
		return &h
	}
	return nil
}

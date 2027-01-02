// Package account deletes bspoke accounts (M5 T9, as decided in M5-D4).
package account

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Groups takes an account out of its groups. groups.Service implements it.
type Groups interface {
	Depart(ctx context.Context, did string) error
}

// PDS is the subset of the PDS client deletion uses (admin calls on our PDS).
type PDS interface {
	AccountExists(ctx context.Context, did string) (bool, error)
	DeleteAccount(ctx context.Context, did string) error
}

// AppleRevoker revokes bspoke's access to an Apple ID, given the
// authorization code from a fresh Sign in with Apple. It must check that the
// code belongs to subject (the Apple user ID the account was made with).
type AppleRevoker interface {
	Revoke(ctx context.Context, code, subject string) error
}

// Service deletes accounts.
type Service struct {
	DB     *pgxpool.Pool
	Groups Groups
	PDS    PDS
	// Apple revokes Apple sign-ins; nil means it can't (every Apple deletion
	// then reports appleRevoked false).
	Apple AppleRevoker
	// Hidden is told about each message that disappears, for live clients.
	Hidden func(ctx context.Context, space, uri string)
	// Refreshed is told about each message (by its author) whose reactions
	// changed because the account's reactions went, for live clients.
	Refreshed func(ctx context.Context, space, uri, author string)
}

// Result says how a deletion went.
type Result struct {
	// Apple is true for an account made with Sign in with Apple;
	// AppleRevoked then says whether revoking worked.
	Apple, AppleRevoked bool
}

// Delete deletes did's account as M5-D4 decides: its groups handed over or
// deleted, it removed from every group, and bspoke's rows about it deleted.
// An account on our PDS also loses its messages and then the account itself.
//
// The PDS account goes last, so a failure before it leaves the caller able
// to sign in and retry; every step before it is safe to repeat.
func (s *Service) Delete(ctx context.Context, did, appleCode string) (*Result, error) {
	if err := s.Groups.Depart(ctx, did); err != nil {
		return nil, fmt.Errorf("leaving groups: %w", err)
	}
	ours, err := s.PDS.AccountExists(ctx, did)
	if err != nil {
		return nil, fmt.Errorf("checking the PDS: %w", err)
	}
	var appleSubject string
	err = s.DB.QueryRow(ctx, `SELECT subject FROM identities WHERE did = $1 AND provider = 'apple'`, did).Scan(&appleSubject)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	type hidden struct{ space, uri string }
	type touched struct{ space, uri, author string }
	var gone []hidden
	var reacted []touched
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		gone, reacted = gone[:0], reacted[:0]
		if ours {
			// The records go with the account, and deleting an account tells
			// the sync stream nothing, so the messages are tombstoned here.
			// Dropping the membership rows too means a late or replayed copy
			// of one is ignored ("not a member then").
			rows, err := tx.Query(ctx, `
				UPDATE messages SET text = '', images = NULL, record = NULL, deleted_at = now()
				WHERE author_did = $1 AND deleted_at IS NULL RETURNING space, uri`, did)
			if err != nil {
				return err
			}
			for rows.Next() {
				var h hidden
				if err := rows.Scan(&h.space, &h.uri); err != nil {
					rows.Close()
					return err
				}
				gone = append(gone, h)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
			// Its reactions (M7) go the same way. Each message they were on
			// is reported once, if we have it.
			rows, err = tx.Query(ctx, `
				WITH r AS (
					UPDATE reactions SET deleted_at = now()
					WHERE reactor_did = $1 AND deleted_at IS NULL RETURNING space, subject_uri)
				SELECT DISTINCT r.space, r.subject_uri, m.author_did
				FROM r JOIN messages m ON m.uri = r.subject_uri`, did)
			if err != nil {
				return err
			}
			for rows.Next() {
				var t touched
				if err := rows.Scan(&t.space, &t.uri, &t.author); err != nil {
					rows.Close()
					return err
				}
				reacted = append(reacted, t)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM group_members WHERE did = $1`, did); err != nil {
				return err
			}
		}
		// An account hosted elsewhere keeps its messages and its (ended)
		// membership periods, which say whose messages they are.
		for _, q := range []string{
			`DELETE FROM identities WHERE did = $1`,
			`DELETE FROM push_tokens WHERE did = $1`,
			`DELETE FROM profiles WHERE did = $1`,
			`DELETE FROM viewer_choices WHERE did = $1`,
			`DELETE FROM viewer_installs WHERE did = $1`,
			`DELETE FROM viewer_reports WHERE reporter_did = $1`,
			// Viewers they published go from bspoke too (every kept version,
			// and others' installs of them, whose channels show the default).
			`DELETE FROM viewer_choices WHERE viewer IN (SELECT uri FROM viewers WHERE author_did = $1)`,
			`DELETE FROM viewers WHERE author_did = $1`,
			`DELETE FROM blocks WHERE blocker_did = $1 OR subject_did = $1`,
			`DELETE FROM reports WHERE reporter_did = $1`,
			`DELETE FROM reconcile_writers WHERE author_did = $1`,
			`DELETE FROM accounts WHERE did = $1`,
		} {
			if _, err := tx.Exec(ctx, q, did); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("deleting rows: %w", err)
	}
	if s.Hidden != nil {
		for _, h := range gone {
			s.Hidden(ctx, h.space, h.uri)
		}
	}
	if s.Refreshed != nil {
		for _, t := range reacted {
			s.Refreshed(ctx, t.space, t.uri, t.author)
		}
	}

	res := &Result{Apple: appleSubject != ""}
	if res.Apple {
		// Best effort (M5-D4): a failure doesn't stop the deletion.
		switch {
		case appleCode == "":
			slog.WarnContext(ctx, "account deletion: no Apple code; not revoked", "did", did)
		case s.Apple == nil:
			slog.WarnContext(ctx, "account deletion: Apple revoking isn't configured", "did", did)
		default:
			if err := s.Apple.Revoke(ctx, appleCode, appleSubject); err != nil {
				slog.WarnContext(ctx, "account deletion: Apple revoke failed", "did", did, "err", err)
			} else {
				res.AppleRevoked = true
			}
		}
	}

	if ours {
		if err := s.PDS.DeleteAccount(ctx, did); err != nil {
			return nil, fmt.Errorf("deleting the PDS account: %w", err)
		}
	}
	slog.InfoContext(ctx, "account deleted", "did", did, "ours", ours, "messages", len(gone),
		"apple", res.Apple, "appleRevoked", res.AppleRevoked)
	return res, nil
}

// Register adds social.bspoke.auth.deleteAccount (service auth).
func (s *Service) Register(handle func(httpMethod, nsid string, h http.Handler)) {
	handle(http.MethodPost, "social.bspoke.auth.deleteAccount", http.HandlerFunc(s.deleteAccount))
}

func (s *Service) deleteAccount(w http.ResponseWriter, r *http.Request) {
	var in bspoke.AuthDeleteAccount_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "InvalidRequest", "message": "request body must be JSON"})
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	code := ""
	if in.AppleAuthorizationCode != nil {
		code = *in.AppleAuthorizationCode
	}
	// Finish even if the app goes away mid-way: a half-done deletion would
	// need the user to come back and retry.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 2*time.Minute)
	defer cancel()
	res, err := s.Delete(ctx, caller.String(), code)
	if err != nil {
		slog.ErrorContext(ctx, "deleteAccount failed", "did", caller, "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "InternalServerError", "message": "couldn't delete the account; try again"})
		return
	}
	out := bspoke.AuthDeleteAccount_Output{}
	if res.Apple {
		out.AppleRevoked = &res.AppleRevoked
	}
	writeJSON(w, http.StatusOK, out)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

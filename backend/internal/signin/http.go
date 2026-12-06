package signin

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Register adds the sign-in XRPC methods, which take no service auth.
func (s *Service) Register(handlePublic func(httpMethod, nsid string, h http.Handler)) {
	handlePublic(http.MethodPost, "social.bspoke.auth.signInWithGoogle", http.HandlerFunc(s.signInWithGoogle))
}

func (s *Service) signInWithGoogle(w http.ResponseWriter, r *http.Request) {
	var in bspoke.AuthSignInWithGoogle_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in); err != nil || in.IdToken == "" {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "idToken is required")
		return
	}
	code := ""
	if in.InviteCode != nil {
		code = *in.InviteCode
	}
	res, err := s.Google(r.Context(), in.IdToken, code)
	if errors.Is(err, ErrInviteRequired) {
		writeError(w, http.StatusForbidden, "InviteRequired", "bspoke is invite-only for now: ask a friend for an invite link")
		return
	}
	if errors.Is(err, ErrInvalidInvite) {
		writeError(w, http.StatusForbidden, "InvalidInvite", "this invite link is no longer valid: ask for a new one")
		return
	}
	if errors.Is(err, ErrInvalidToken) {
		slog.InfoContext(r.Context(), "google sign-in rejected", "err", err)
		writeError(w, http.StatusUnauthorized, "InvalidToken", "the Google sign-in couldn't be verified")
		return
	}
	if err != nil {
		slog.ErrorContext(r.Context(), "google sign-in failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "sign-in failed; try again")
		return
	}
	if res.Created {
		slog.InfoContext(r.Context(), "account created", "provider", "google", "did", res.Session.DID)
	}
	writeJSON(w, http.StatusOK, bspoke.AuthSignInWithGoogle_Output{
		Did: res.Session.DID, Handle: res.Session.Handle,
		AccessJwt: res.Session.AccessJwt, RefreshJwt: res.Session.RefreshJwt, Created: res.Created,
	})
}

func writeError(w http.ResponseWriter, code int, name, msg string) {
	writeJSON(w, code, map[string]string{"error": name, "message": msg})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

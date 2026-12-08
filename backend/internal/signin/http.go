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
	handlePublic(http.MethodPost, "social.bspoke.auth.signInWithApple", http.HandlerFunc(s.signInWithApple))
}

func (s *Service) signInWithGoogle(w http.ResponseWriter, r *http.Request) {
	var in bspoke.AuthSignInWithGoogle_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in); err != nil || in.IdToken == "" {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "idToken is required")
		return
	}
	res, err := s.Google(r.Context(), in.IdToken, deref(in.InviteCode))
	if !s.answerError(w, r, "google", err) {
		return
	}
	writeJSON(w, http.StatusOK, bspoke.AuthSignInWithGoogle_Output{
		Did: res.Session.DID, Handle: res.Session.Handle,
		AccessJwt: res.Session.AccessJwt, RefreshJwt: res.Session.RefreshJwt, Created: res.Created,
	})
	logCreated(r, "google", res)
}

func (s *Service) signInWithApple(w http.ResponseWriter, r *http.Request) {
	var in bspoke.AuthSignInWithApple_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in); err != nil || in.IdentityToken == "" {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "identityToken is required")
		return
	}
	res, err := s.Apple(r.Context(), in.IdentityToken, deref(in.InviteCode), deref(in.GivenName))
	if !s.answerError(w, r, "apple", err) {
		return
	}
	writeJSON(w, http.StatusOK, bspoke.AuthSignInWithApple_Output{
		Did: res.Session.DID, Handle: res.Session.Handle,
		AccessJwt: res.Session.AccessJwt, RefreshJwt: res.Session.RefreshJwt, Created: res.Created,
	})
	logCreated(r, "apple", res)
}

// answerError writes the response for a failed sign-in and reports whether
// there was no error to answer.
func (s *Service) answerError(w http.ResponseWriter, r *http.Request, provider string, err error) bool {
	name := map[string]string{"google": "Google", "apple": "Apple"}[provider]
	switch {
	case err == nil:
		return true
	case errors.Is(err, ErrInviteRequired):
		writeError(w, http.StatusForbidden, "InviteRequired", "bspoke is invite-only for now: ask a friend for an invite link")
	case errors.Is(err, ErrInvalidInvite):
		writeError(w, http.StatusForbidden, "InvalidInvite", "this invite link is no longer valid: ask for a new one")
	case errors.Is(err, ErrInvalidToken):
		slog.InfoContext(r.Context(), provider+" sign-in rejected", "err", err)
		writeError(w, http.StatusUnauthorized, "InvalidToken", "the "+name+" sign-in couldn't be verified")
	case errors.Is(err, ErrAppleDisabled):
		writeError(w, http.StatusNotImplemented, "MethodNotImplemented", err.Error())
	default:
		slog.ErrorContext(r.Context(), provider+" sign-in failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "sign-in failed; try again")
	}
	return false
}

func logCreated(r *http.Request, provider string, res *Result) {
	if res.Created {
		slog.InfoContext(r.Context(), "account created", "provider", provider, "did", res.Session.DID)
	}
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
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

package push

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// RegisterMethods adds the notification XRPC methods (both need service auth).
func (s *Service) RegisterMethods(handle func(httpMethod, nsid string, h http.Handler)) {
	handle(http.MethodPost, "social.bspoke.notification.registerPush", http.HandlerFunc(s.registerPush))
	handle(http.MethodPost, "social.bspoke.notification.unregisterPush", http.HandlerFunc(s.unregisterPush))
}

func (s *Service) registerPush(w http.ResponseWriter, r *http.Request) {
	var in bspoke.NotificationRegisterPush_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	err := s.Register(r.Context(), caller, in.Token, in.Platform)
	switch {
	case errors.Is(err, ErrInvalid) && !tokenRE.MatchString(in.Token):
		writeError(w, http.StatusBadRequest, "InvalidToken", err.Error())
	case errors.Is(err, ErrInvalid):
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
	case err != nil:
		slog.ErrorContext(r.Context(), "registerPush failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't register this device")
	default:
		w.WriteHeader(http.StatusOK)
	}
}

func (s *Service) unregisterPush(w http.ResponseWriter, r *http.Request) {
	var in bspoke.NotificationUnregisterPush_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	if err := s.Unregister(r.Context(), caller, in.Token); err != nil {
		slog.ErrorContext(r.Context(), "unregisterPush failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't unregister this device")
		return
	}
	w.WriteHeader(http.StatusOK)
}

func writeError(w http.ResponseWriter, code int, name, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": name, "message": msg})
}

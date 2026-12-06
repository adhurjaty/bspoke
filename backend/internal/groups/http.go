package groups

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Register adds the group XRPC methods.
func (s *Service) Register(handle func(httpMethod, nsid string, h http.Handler)) {
	handle(http.MethodPost, "social.bspoke.group.createGroup", http.HandlerFunc(s.createGroup))
	handle(http.MethodGet, "social.bspoke.group.getGroups", http.HandlerFunc(s.getGroups))
}

func (s *Service) createGroup(w http.ResponseWriter, r *http.Request) {
	var in bspoke.GroupCreateGroup_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	desc := ""
	if in.Description != nil {
		desc = *in.Description
	}
	caller, _ := serviceauth.DID(r.Context()) // set by the auth middleware
	g, err := s.Create(r.Context(), caller, CreateInput{Name: in.Name, Description: desc, ClientKey: in.ClientKey})
	if errors.Is(err, ErrInvalid) {
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
		return
	}
	if err != nil {
		slog.ErrorContext(r.Context(), "createGroup failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't create the group; retry with the same clientKey")
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Service) getGroups(w http.ResponseWriter, r *http.Request) {
	caller, _ := serviceauth.DID(r.Context())
	groups, err := s.List(r.Context(), caller)
	if err != nil {
		slog.ErrorContext(r.Context(), "getGroups failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't load groups")
		return
	}
	writeJSON(w, http.StatusOK, bspoke.GroupGetGroups_Output{Groups: groups})
}

func writeError(w http.ResponseWriter, code int, name, msg string) {
	writeJSON(w, code, map[string]string{"error": name, "message": msg})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

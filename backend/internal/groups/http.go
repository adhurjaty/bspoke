package groups

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Register adds the group XRPC methods: handle for those that need service
// auth, handlePublic for the invite preview, which the web page calls.
func (s *Service) Register(handle, handlePublic func(httpMethod, nsid string, h http.Handler)) {
	handlePublic(http.MethodGet, "social.bspoke.group.getInvitePreview", s.previewLimit(http.HandlerFunc(s.getInvitePreview)))
	handle(http.MethodPost, "social.bspoke.group.createGroup", http.HandlerFunc(s.createGroup))
	handle(http.MethodGet, "social.bspoke.group.getGroups", http.HandlerFunc(s.getGroups))
	handle(http.MethodGet, "social.bspoke.group.getInviteLink", http.HandlerFunc(s.getInviteLink))
	handle(http.MethodPost, "social.bspoke.group.resetInviteLink", http.HandlerFunc(s.resetInviteLink))
	handle(http.MethodPost, "social.bspoke.group.joinGroup", http.HandlerFunc(s.joinGroup))
}

func (s *Service) joinGroup(w http.ResponseWriter, r *http.Request) {
	var in bspoke.GroupJoinGroup_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	g, err := s.Join(r.Context(), caller, in.Code)
	switch {
	case errors.Is(err, ErrInvalidInvite):
		writeError(w, http.StatusNotFound, "InvalidInvite", "this invite link is no longer valid")
	case err != nil:
		slog.ErrorContext(r.Context(), "joinGroup failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't join the group; try again")
	default:
		slog.InfoContext(r.Context(), "joined group", "group", g.Space, "did", caller)
		writeJSON(w, http.StatusOK, g)
	}
}

func (s *Service) getInviteLink(w http.ResponseWriter, r *http.Request) {
	s.inviteLink(w, r, r.URL.Query().Get("space"), false)
}

func (s *Service) resetInviteLink(w http.ResponseWriter, r *http.Request) {
	var in bspoke.GroupResetInviteLink_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	s.inviteLink(w, r, in.Space, true)
}

func (s *Service) inviteLink(w http.ResponseWriter, r *http.Request, space string, reset bool) {
	if space == "" {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "space is required")
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	link, err := s.InviteLink(r.Context(), caller, space, reset)
	switch {
	case errors.Is(err, ErrGroupNotFound):
		writeError(w, http.StatusNotFound, "GroupNotFound", err.Error())
	case errors.Is(err, ErrNotOwner):
		writeError(w, http.StatusForbidden, "NotGroupOwner", err.Error())
	case err != nil:
		slog.ErrorContext(r.Context(), "invite link failed", "err", err, "reset", reset)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't load the invite link")
	default:
		writeJSON(w, http.StatusOK, link)
	}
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
	if errors.Is(err, ErrCreationNotAllowed) {
		writeError(w, http.StatusForbidden, "GroupCreationNotAllowed", "join a group with an invite link before creating your own")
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

func (s *Service) getInvitePreview(w http.ResponseWriter, r *http.Request) {
	// The invite page on the website fetches this; a simple GET, so the
	// allow-origin header is all CORS needs.
	if origin := r.Header.Get("Origin"); origin != "" && slices.Contains(s.WebOrigins, origin) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Add("Vary", "Origin")
	}
	w.Header().Set("Cache-Control", "no-store") // a reset must take effect at once
	name, err := s.InvitePreview(r.Context(), r.URL.Query().Get("code"))
	switch {
	case errors.Is(err, ErrInvalidInvite):
		writeError(w, http.StatusNotFound, "InvalidInvite", "this invite link is no longer valid")
	case err != nil:
		slog.ErrorContext(r.Context(), "invite preview failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't load the invite")
	default:
		writeJSON(w, http.StatusOK, bspoke.GroupGetInvitePreview_Output{Name: name})
	}
}

func (s *Service) previewLimit(h http.Handler) http.Handler {
	if s.PreviewLimit == nil {
		return h
	}
	return s.PreviewLimit(h)
}

func writeError(w http.ResponseWriter, code int, name, msg string) {
	writeJSON(w, code, map[string]string{"error": name, "message": msg})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

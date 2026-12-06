package moderation

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Register adds the moderation XRPC methods (all need service auth).
func (s *Service) Register(handle func(httpMethod, nsid string, h http.Handler)) {
	handle(http.MethodPost, "social.bspoke.moderation.createReport", http.HandlerFunc(s.createReport))
	handle(http.MethodGet, "social.bspoke.moderation.getReports", http.HandlerFunc(s.getReports))
	handle(http.MethodPost, "social.bspoke.moderation.dismissReports", http.HandlerFunc(s.dismissReports))
	handle(http.MethodPost, "social.bspoke.moderation.takedown", http.HandlerFunc(s.takedown))
	handle(http.MethodPost, "social.bspoke.moderation.blockAccount", http.HandlerFunc(s.blockAccount))
	handle(http.MethodPost, "social.bspoke.moderation.unblockAccount", http.HandlerFunc(s.unblockAccount))
	handle(http.MethodGet, "social.bspoke.moderation.getBlocks", http.HandlerFunc(s.getBlocks))
}

func (s *Service) createReport(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ModerationCreateReport_Input
	if !decode(w, r, &in) {
		return
	}
	rep := Report{Space: in.Space, Message: in.Message, Reason: in.Reason}
	if in.Note != nil {
		rep.Note = *in.Note
	}
	caller, _ := serviceauth.DID(r.Context())
	if err := s.CreateReport(r.Context(), caller, rep); err != nil {
		fail(w, r, "createReport", err)
		return
	}
	slog.InfoContext(r.Context(), "message reported", "group", in.Space, "reason", in.Reason)
	w.WriteHeader(http.StatusOK)
}

func (s *Service) getReports(w http.ResponseWriter, r *http.Request) {
	caller, _ := serviceauth.DID(r.Context())
	reports, err := s.Reports(r.Context(), caller, r.URL.Query().Get("space"))
	if err != nil {
		fail(w, r, "getReports", err)
		return
	}
	writeJSON(w, http.StatusOK, bspoke.ModerationGetReports_Output{Reports: reports})
}

func (s *Service) dismissReports(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ModerationDismissReports_Input
	if !decode(w, r, &in) {
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	if err := s.DismissReports(r.Context(), caller, in.Space, in.Message); err != nil {
		fail(w, r, "dismissReports", err)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (s *Service) takedown(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ModerationTakedown_Input
	if !decode(w, r, &in) {
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	if err := s.Takedown(r.Context(), caller, in.Space, in.Message); err != nil {
		fail(w, r, "takedown", err)
		return
	}
	slog.InfoContext(r.Context(), "message taken down", "group", in.Space, "uri", in.Message)
	w.WriteHeader(http.StatusOK)
}

func (s *Service) blockAccount(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ModerationBlockAccount_Input
	if !decode(w, r, &in) {
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	if err := s.Block(r.Context(), caller, in.Subject); err != nil {
		fail(w, r, "blockAccount", err)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (s *Service) unblockAccount(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ModerationUnblockAccount_Input
	if !decode(w, r, &in) {
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	if err := s.Unblock(r.Context(), caller, in.Subject); err != nil {
		fail(w, r, "unblockAccount", err)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (s *Service) getBlocks(w http.ResponseWriter, r *http.Request) {
	caller, _ := serviceauth.DID(r.Context())
	blocks, err := s.Blocks(r.Context(), caller)
	if err != nil {
		fail(w, r, "getBlocks", err)
		return
	}
	writeJSON(w, http.StatusOK, bspoke.ModerationGetBlocks_Output{Blocks: blocks})
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return false
	}
	return true
}

func fail(w http.ResponseWriter, r *http.Request, method string, err error) {
	switch {
	case errors.Is(err, ErrGroupNotFound):
		writeError(w, http.StatusNotFound, "GroupNotFound", err.Error())
	case errors.Is(err, ErrNotOwner):
		writeError(w, http.StatusForbidden, "NotGroupOwner", err.Error())
	case errors.Is(err, ErrMessageNotFound):
		writeError(w, http.StatusNotFound, "MessageNotFound", "That message isn't there any more.")
	case errors.Is(err, ErrSelf) && method == "createReport":
		writeError(w, http.StatusBadRequest, "CannotReportSelf", "that's your own message")
	case errors.Is(err, ErrSelf):
		writeError(w, http.StatusBadRequest, "CannotBlockSelf", "you can't block yourself")
	case errors.Is(err, ErrInvalid):
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
	default:
		slog.ErrorContext(r.Context(), method+" failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "something went wrong; try again")
	}
}

func writeError(w http.ResponseWriter, code int, name, msg string) {
	writeJSON(w, code, map[string]string{"error": name, "message": msg})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

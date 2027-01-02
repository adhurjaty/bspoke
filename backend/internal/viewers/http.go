package viewers

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/ipfs/go-cid"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Register adds the viewer methods (service auth). limit, if not nil, wraps
// the two that can reach authors' PDSes.
func (s *Service) Register(handle func(httpMethod, nsid string, h http.Handler), limit func(http.Handler) http.Handler) {
	if limit == nil {
		limit = func(h http.Handler) http.Handler { return h }
	}
	handle(http.MethodGet, "social.bspoke.viewers.getViewer", limit(http.HandlerFunc(s.getViewer)))
	handle(http.MethodGet, "social.bspoke.viewers.getViewerHtml", limit(http.HandlerFunc(s.getViewerHtml)))
	handle(http.MethodGet, "social.bspoke.actor.getInstalledViewers", http.HandlerFunc(s.getInstalledViewers))
	handle(http.MethodPost, "social.bspoke.actor.installViewer", http.HandlerFunc(s.installViewer))
	handle(http.MethodPost, "social.bspoke.actor.uninstallViewer", http.HandlerFunc(s.uninstallViewer))
	handle(http.MethodPost, "social.bspoke.moderation.reportViewer", http.HandlerFunc(s.reportViewer))
}

// optionalCID parses a cid parameter; "" is undefined.
func optionalCID(s string) (cid.Cid, bool) {
	if s == "" {
		return cid.Undef, true
	}
	c, err := cid.Decode(s)
	return c, err == nil
}

func (s *Service) getViewer(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	c, ok := optionalCID(q.Get("cid"))
	if !ok {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "cid isn't a CID")
		return
	}
	v, err := s.Get(r.Context(), q.Get("uri"), c)
	if err != nil {
		s.fail(w, r, "getViewer", err)
		return
	}
	writeJSON(w, http.StatusOK, bspoke.ViewersGetViewer_Output{Viewer: v})
}

func (s *Service) getViewerHtml(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	c, ok := optionalCID(q.Get("cid"))
	if !ok || !c.Defined() {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "uri and cid are required")
		return
	}
	html, err := s.HTML(r.Context(), q.Get("uri"), c)
	if err != nil {
		s.fail(w, r, "getViewerHtml", err)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	// A version never changes, but a takedown must stop new loads, so
	// phones cache privately and not for long (the app keeps its own copy
	// by CID).
	h.Set("Cache-Control", "private, max-age=300")
	h.Set("X-Content-Type-Options", "nosniff")
	// Opened in a browser, it doesn't run: viewers run only in the app's
	// sandbox.
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(html)
}

func installedView(i *Installed) *bspoke.ActorDefs_InstalledViewer {
	return &bspoke.ActorDefs_InstalledViewer{Viewer: i.View, InstalledAt: i.InstalledAt.UTC().Format(datetimeLayout)}
}

func (s *Service) getInstalledViewers(w http.ResponseWriter, r *http.Request) {
	caller, _ := serviceauth.DID(r.Context())
	list, err := s.List(r.Context(), caller.String())
	if err != nil {
		s.fail(w, r, "getInstalledViewers", err)
		return
	}
	out := bspoke.ActorGetInstalledViewers_Output{Viewers: []*bspoke.ActorDefs_InstalledViewer{}}
	for i := range list {
		out.Viewers = append(out.Viewers, installedView(&list[i]))
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) installViewer(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ActorInstallViewer_Input
	if !decode(w, r, &in) {
		return
	}
	c, err := cid.Decode(in.Cid)
	if err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "cid isn't a CID")
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	i, err := s.Install(r.Context(), caller.String(), in.Uri, c)
	if err != nil {
		s.fail(w, r, "installViewer", err)
		return
	}
	writeJSON(w, http.StatusOK, bspoke.ActorInstallViewer_Output{Viewer: installedView(i)})
}

func (s *Service) uninstallViewer(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ActorUninstallViewer_Input
	if !decode(w, r, &in) {
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	if err := s.Uninstall(r.Context(), caller.String(), in.Uri); err != nil {
		s.fail(w, r, "uninstallViewer", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
}

func (s *Service) reportViewer(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ModerationReportViewer_Input
	if !decode(w, r, &in) {
		return
	}
	c, err := cid.Decode(in.Cid)
	if err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "cid isn't a CID")
		return
	}
	note := ""
	if in.Note != nil {
		note = *in.Note
	}
	caller, _ := serviceauth.DID(r.Context())
	if err := s.CreateReport(r.Context(), caller.String(), in.Uri, c, in.Reason, note); err != nil {
		s.fail(w, r, "reportViewer", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return false
	}
	return true
}

func (s *Service) fail(w http.ResponseWriter, r *http.Request, method string, err error) {
	switch {
	case errors.Is(err, ErrInvalid):
		writeError(w, http.StatusBadRequest, "InvalidRequest", err.Error())
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusBadRequest, "ViewerNotFound", "no such viewer or version")
	case errors.Is(err, ErrInvalidRecord):
		writeError(w, http.StatusBadRequest, "InvalidViewer", "not a valid social.bspoke.viewer record")
	case errors.Is(err, ErrTakenDown):
		writeError(w, http.StatusBadRequest, "ViewerTakenDown", "bspoke took this viewer down")
	case errors.Is(err, ErrUnsupported):
		writeError(w, http.StatusBadRequest, "UnsupportedViewer", "bspoke can't run this viewer yet")
	case errors.Is(err, ErrTooMany):
		writeError(w, http.StatusBadRequest, "TooManyViewers", "uninstall some viewers first")
	case errors.Is(err, ErrSelf):
		writeError(w, http.StatusBadRequest, "CannotReportSelf", "that's your own viewer")
	default:
		slog.ErrorContext(r.Context(), method, "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "something went wrong")
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, name, msg string) {
	writeJSON(w, code, map[string]string{"error": name, "message": msg})
}

// Package server routes the backend's HTTP API.
package server

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/adhurjaty/bspoke/backend/internal/didweb"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
)

// Pinger reports whether the database is reachable.
type Pinger interface {
	Ping(context.Context) error
}

// Check reports one part of the backend for /health: details to show, and
// a problem ("" if none) that makes /health fail.
type Check func(ctx context.Context) (details any, problem string)

// Server is the backend's HTTP handler.
type Server struct {
	mux     *http.ServeMux
	auth    func(http.Handler) http.Handler
	db      Pinger
	version string
	started time.Time
	checks  []namedCheck
}

type namedCheck struct {
	name  string
	check Check
}

// New returns a server for the did:web of host. Every XRPC method requires
// service auth checked by v, and accounts must pass policy (nil allows all).
func New(host, version string, db Pinger, v serviceauth.Validator, policy serviceauth.HostPolicy, opts ...serviceauth.Option) *Server {
	s := &Server{mux: http.NewServeMux(), auth: serviceauth.Middleware(v, policy, opts...), db: db, version: version, started: time.Now()}
	s.mux.HandleFunc("GET /health", s.health)
	s.mux.Handle("GET /.well-known/did.json", didweb.Handler(host))
	s.mux.HandleFunc("/xrpc/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotImplemented, map[string]string{"error": "MethodNotImplemented", "message": "unknown XRPC method"})
	})
	return s
}

// AddCheck adds a part to /health under name. Register checks before
// serving.
func (s *Server) AddCheck(name string, c Check) {
	s.checks = append(s.checks, namedCheck{name, c})
}

// HandleXRPC registers an XRPC method (GET for queries, POST for procedures).
// The handler runs only for callers with a valid service-auth token for this
// method; serviceauth.DID gives their DID.
func (s *Server) HandleXRPC(httpMethod, nsid string, h http.Handler) {
	s.mux.Handle(httpMethod+" /xrpc/"+nsid, s.auth(h))
}

// HandlePublicXRPC registers an XRPC method that needs no service auth (for
// sign-in, where the caller has no account yet). Handlers must authenticate
// the request some other way.
func (s *Server) HandlePublicXRPC(httpMethod, nsid string, h http.Handler) {
	s.mux.Handle(httpMethod+" /xrpc/"+nsid, h)
}

// Handle registers a non-XRPC route (e.g. "GET /ws"); h does its own auth.
func (s *Server) Handle(pattern string, h http.Handler) { s.mux.Handle(pattern, h) }

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.mux.ServeHTTP(w, r) }

// health answers 200 with status "ok", or 503 naming the problems, for the
// outside uptime check (M5 D1), with each check's details.
func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	var problems []string
	if err := s.db.Ping(ctx); err != nil {
		problems = append(problems, "database unavailable")
	}
	checks := map[string]any{}
	for _, c := range s.checks {
		details, problem := c.check(ctx)
		checks[c.name] = details
		if problem != "" {
			problems = append(problems, problem)
		}
	}
	status, code := "ok", http.StatusOK
	if len(problems) > 0 {
		status, code = strings.Join(problems, "; "), http.StatusServiceUnavailable
	}
	out := map[string]any{"status": status, "version": s.version, "uptimeS": int64(time.Since(s.started).Seconds())}
	if len(checks) > 0 {
		out["checks"] = checks
	}
	writeJSON(w, code, out)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

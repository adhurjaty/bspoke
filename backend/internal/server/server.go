// Package server routes the backend's HTTP API.
package server

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/adhurjaty/bspoke/backend/internal/didweb"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
)

// Pinger reports whether the database is reachable.
type Pinger interface {
	Ping(context.Context) error
}

// Server is the backend's HTTP handler.
type Server struct {
	mux     *http.ServeMux
	auth    func(http.Handler) http.Handler
	db      Pinger
	version string
}

// New returns a server for the did:web of host. Every XRPC method requires
// service auth checked by v, and accounts must pass policy (nil allows all).
func New(host, version string, db Pinger, v serviceauth.Validator, policy serviceauth.HostPolicy) *Server {
	s := &Server{mux: http.NewServeMux(), auth: serviceauth.Middleware(v, policy), db: db, version: version}
	s.mux.HandleFunc("GET /health", s.health)
	s.mux.Handle("GET /.well-known/did.json", didweb.Handler(host))
	s.mux.HandleFunc("/xrpc/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotImplemented, map[string]string{"error": "MethodNotImplemented", "message": "unknown XRPC method"})
	})
	return s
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

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	status, code := "ok", http.StatusOK
	if err := s.db.Ping(ctx); err != nil {
		status, code = "database unavailable", http.StatusServiceUnavailable
	}
	writeJSON(w, code, map[string]string{"status": status, "version": s.version})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

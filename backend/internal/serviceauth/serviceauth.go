// Package serviceauth authenticates XRPC requests made with atproto
// inter-service auth: a JWT the caller's PDS signs with the account's signing
// key (com.atproto.server.getServiceAuth), scoped to our service DID (aud)
// and to one XRPC method (lxm).
package serviceauth

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/bluesky-social/indigo/atproto/auth"
	"github.com/bluesky-social/indigo/atproto/syntax"
)

type ctxKey struct{}

// DID returns the authenticated caller, set by Middleware.
func DID(ctx context.Context) (syntax.DID, bool) {
	did, ok := ctx.Value(ctxKey{}).(syntax.DID)
	return did, ok
}

// Validator checks a token for one XRPC method and returns the caller's DID.
// *auth.ServiceAuthValidator implements it.
type Validator interface {
	Validate(ctx context.Context, token string, lxm *syntax.NSID) (syntax.DID, error)
}

var _ Validator = (*auth.ServiceAuthValidator)(nil)

// FailureLimiter limits failed authentications per client (see
// ratelimit.Failures).
type FailureLimiter interface {
	Blocked(*http.Request) bool
	Failed(*http.Request)
}

// Option configures Middleware.
type Option func(*options)

type options struct{ limit FailureLimiter }

// WithFailureLimit answers 429 to clients that sent too many bad tokens,
// before checking theirs (a check can mean resolving an unknown DID).
func WithFailureLimit(l FailureLimiter) Option { return func(o *options) { o.limit = l } }

// Middleware requires a valid service-auth token on every request. Unlike
// indigo's own middleware it fails closed: the request must be an XRPC call
// (/xrpc/<nsid>) and the token's lxm must name that method. If policy is set,
// it also refuses accounts the policy rejects (403 AccountHostUnsupported).
func Middleware(v Validator, policy HostPolicy, opts ...Option) func(http.Handler) http.Handler {
	var o options
	for _, opt := range opts {
		opt(&o)
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			method, ok := strings.CutPrefix(r.URL.Path, "/xrpc/")
			nsid, err := syntax.ParseNSID(method)
			if !ok || err != nil {
				writeError(w, http.StatusNotFound, "MethodNotImplemented", "not an XRPC method")
				return
			}
			if o.limit != nil && o.limit.Blocked(r) {
				writeError(w, http.StatusTooManyRequests, "RateLimitExceeded", "too many failed sign-ins; try again shortly")
				return
			}
			token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
			if !ok || token == "" {
				unauthorized(w, "service auth token required")
				return
			}
			did, err := v.Validate(r.Context(), token, &nsid)
			if err != nil {
				slog.InfoContext(r.Context(), "service auth rejected", "method", nsid, "err", err)
				if o.limit != nil {
					o.limit.Failed(r)
				}
				unauthorized(w, "invalid service auth token")
				return
			}
			if policy != nil {
				if err := policy(r.Context(), did); err != nil {
					if errors.Is(err, ErrHostUnsupported) {
						writeError(w, http.StatusForbidden, "AccountHostUnsupported", "accounts on this host can't use bspoke yet")
						return
					}
					slog.WarnContext(r.Context(), "host policy check failed", "did", did, "err", err)
					writeError(w, http.StatusServiceUnavailable, "IdentityUnavailable", "couldn't check the account's host")
					return
				}
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, did)))
		})
	}
}

func unauthorized(w http.ResponseWriter, msg string) {
	w.Header().Set("WWW-Authenticate", "Bearer")
	writeError(w, http.StatusUnauthorized, "AuthenticationRequired", msg)
}

// writeError writes an XRPC error body.
func writeError(w http.ResponseWriter, code int, name, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": name, "message": msg})
}

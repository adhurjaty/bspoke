// Package ratelimit limits requests per client IP, for public endpoints.
package ratelimit

import (
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// idle is how long a client's bucket is kept after its last request.
const idle = 10 * time.Minute

// PerIP allows each client IP a sustained rate r with bursts of burst, and
// answers the rest with 429 RateLimitExceeded. Buckets live in memory, so the
// limit is per backend instance.
func PerIP(r rate.Limit, burst int) func(http.Handler) http.Handler {
	l := &limiter{r: r, burst: burst, clients: map[string]*client{}, now: time.Now}
	return l.middleware
}

type client struct {
	lim  *rate.Limiter
	seen time.Time
}

type limiter struct {
	r       rate.Limit
	burst   int
	mu      sync.Mutex
	clients map[string]*client
	swept   time.Time
	now     func() time.Time
}

func (l *limiter) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !l.allow(ClientIP(r)) {
			WriteTooMany(w)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// WriteTooMany answers 429 RateLimitExceeded.
func WriteTooMany(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Retry-After", "10")
	w.WriteHeader(http.StatusTooManyRequests)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": "RateLimitExceeded", "message": "too many requests; try again shortly"})
}

// Failures limits failed attempts (bad tokens) per client IP: each failure
// spends from a bucket of burst that refills at r, and an IP whose bucket is
// empty is refused before its next attempt is even checked. Successful
// attempts cost nothing, so callers that don't fail are never limited.
type Failures struct{ l *limiter }

// NewFailures allows each IP burst failures, then r failures a second.
func NewFailures(r rate.Limit, burst int) *Failures {
	return &Failures{&limiter{r: r, burst: burst, clients: map[string]*client{}, now: time.Now}}
}

// Blocked reports whether r's IP has used up its failures.
func (f *Failures) Blocked(r *http.Request) bool {
	ip := ClientIP(r)
	f.l.mu.Lock()
	defer f.l.mu.Unlock()
	c := f.l.clientLocked(ip)
	return c.lim.TokensAt(f.l.now()) < 1
}

// Failed counts a failed attempt from r's IP.
func (f *Failures) Failed(r *http.Request) { f.l.allow(ClientIP(r)) }

func (l *limiter) allow(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.clientLocked(ip).lim.AllowN(l.now(), 1)
}

// clientLocked returns ip's bucket, sweeping idle ones now and then.
func (l *limiter) clientLocked(ip string) *client {
	now := l.now()
	if now.Sub(l.swept) > idle {
		for k, c := range l.clients {
			if now.Sub(c.seen) > idle {
				delete(l.clients, k)
			}
		}
		l.swept = now
	}
	c, ok := l.clients[ip]
	if !ok {
		c = &client{lim: rate.NewLimiter(l.r, l.burst)}
		l.clients[ip] = c
	}
	c.seen = now
	return c
}

// ClientIP is the address of the client that reached our proxy. In
// production Caddy sits in front and replaces any X-Forwarded-For an
// untrusted client sends, so the rightmost entry is the real client;
// without the header (local development) it's the connection's address.
func ClientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		if ip := strings.TrimSpace(parts[len(parts)-1]); ip != "" {
			return ip
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

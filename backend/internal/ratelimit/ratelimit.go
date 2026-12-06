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
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "10")
			w.WriteHeader(http.StatusTooManyRequests)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "RateLimitExceeded", "message": "too many requests; try again shortly"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (l *limiter) allow(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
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
	return c.lim.AllowN(now, 1)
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

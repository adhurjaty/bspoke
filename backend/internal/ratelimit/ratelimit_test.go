package ratelimit

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"golang.org/x/time/rate"
)

func TestPerIP(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	l := &limiter{r: rate.Every(time.Second), burst: 2, clients: map[string]*client{}, now: func() time.Time { return now }}
	h := l.middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	call := func(xff string) int {
		r := httptest.NewRequest("GET", "/", nil)
		if xff != "" {
			r.Header.Set("X-Forwarded-For", xff)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for i, want := range []int{200, 200, 429} {
		if got := call("203.0.113.1"); got != want {
			t.Fatalf("request %d: %d, want %d", i+1, got, want)
		}
	}
	if got := call("203.0.113.2"); got != 200 {
		t.Fatalf("other client: %d, want 200", got)
	}
	// A spoofed leftmost entry doesn't escape the limit: the proxy's entry is last.
	if got := call("198.51.100.9, 203.0.113.1"); got != 429 {
		t.Fatalf("spoofed X-Forwarded-For: %d, want 429", got)
	}
	now = now.Add(time.Second)
	if got := call("203.0.113.1"); got != 200 {
		t.Fatalf("after refill: %d, want 200", got)
	}
	now = now.Add(idle + time.Second)
	call("203.0.113.3")
	if len(l.clients) != 1 {
		t.Fatalf("idle buckets not swept: %d left", len(l.clients))
	}
}

func TestClientIPWithoutProxy(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "192.0.2.7:51234"
	if got := ClientIP(r); got != "192.0.2.7" {
		t.Fatalf("ClientIP = %q", got)
	}
}

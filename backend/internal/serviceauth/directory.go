package serviceauth

import (
	"context"
	"net"
	"net/http"
	"time"

	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/util/ssrf"
)

// NewDirectory resolves callers' DIDs. It matches indigo's DefaultDirectory
// (SSRF-safe HTTP for did:web and handles, cached) but with a configurable
// PLC URL, so the local stack can use its own PLC directory.
func NewDirectory(plcURL, userAgent string) identity.Directory {
	dialer := ssrf.PublicOnlyDialer()
	base := identity.BaseDirectory{
		PLCURL:    plcURL,
		PLCClient: &http.Client{Timeout: 10 * time.Second},
		HTTPClient: http.Client{
			Timeout:   10 * time.Second,
			Transport: &http.Transport{DialContext: dialer.DialContext, ForceAttemptHTTP2: true},
		},
		Resolver: net.Resolver{Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			d := net.Dialer{Timeout: 3 * time.Second}
			return d.DialContext(ctx, network, address)
		}},
		TryAuthoritativeDNS:   true,
		SkipDNSDomainSuffixes: []string{".bsky.social"},
		UserAgent:             userAgent,
	}
	return identity.NewCacheDirectory(&base, 100_000, 24*time.Hour, 2*time.Minute, 5*time.Minute)
}

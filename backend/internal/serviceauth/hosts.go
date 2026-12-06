package serviceauth

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
)

// ErrHostUnsupported means the caller's account is on a PDS that can't take
// part in bspoke groups yet.
var ErrHostUnsupported = errors.New("account host not supported")

// HostPolicy decides whether an authenticated account may use the backend,
// based on where it's hosted. It returns ErrHostUnsupported (possibly
// wrapped) to refuse an account.
type HostPolicy func(ctx context.Context, did syntax.DID) error

// RejectBlueskyHosted refuses accounts hosted by Bluesky. Decided 2026-12-05:
// Bluesky-hosted accounts stay out until Bluesky supports Spaces for them
// (most have no KEM key, so they can't write to a space). Lift this by
// passing a nil policy once that changes.
func RejectBlueskyHosted(dir identity.Directory) HostPolicy {
	return func(ctx context.Context, did syntax.DID) error {
		ident, err := dir.LookupDID(ctx, did)
		if err != nil {
			return fmt.Errorf("resolving %s: %w", did, err)
		}
		if BlueskyHosted(ident.PDSEndpoint()) {
			return fmt.Errorf("%w: %s is hosted by Bluesky", ErrHostUnsupported, did)
		}
		return nil
	}
}

// BlueskyHosted reports whether a PDS (or OAuth server) URL belongs to
// Bluesky: the bsky.social entryway or one of its *.bsky.network hosts.
func BlueskyHosted(endpoint string) bool {
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return h == "bsky.social" || strings.HasSuffix(h, ".bsky.social") || strings.HasSuffix(h, ".bsky.network")
}

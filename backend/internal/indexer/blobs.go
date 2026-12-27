package indexer

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/bluesky-social/indigo/atproto/atclient"
	"github.com/bluesky-social/indigo/atproto/atcrypto"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/spaces"
	"github.com/ipfs/go-cid"
)

// credentialMargin is how long before its expiry a cached space credential
// is renewed (they last 10 minutes, M6 S1).
const credentialMargin = time.Minute

var (
	// ErrBlobNotFound: the PDS has no such blob in that repo in the space,
	// or no record there uses it.
	ErrBlobNotFound = errors.New("blob not found")
	// errNoDirectory: the indexer was built without a Directory, so it
	// can't read spaces on their PDS.
	errNoDirectory = errors.New("indexer can't read spaces: no directory configured")
)

type cachedSpace struct {
	s   *spaces.Space
	exp time.Time
}

// Blob streams a blob from author's repo in space, with the space's
// credential (exchanged for the group account's delegation, M6-D1). The
// caller closes it. ErrBlobNotFound if the PDS doesn't have it there.
func (ix *Indexer) Blob(ctx context.Context, space string, author syntax.DID, c cid.Cid) (io.ReadCloser, error) {
	for attempt := 0; ; attempt++ {
		s, err := ix.space(ctx, space, attempt > 0)
		if err != nil {
			return nil, err
		}
		rc, err := s.Repo(author).GetBlob(ctx, c)
		var apiErr *atclient.APIError
		switch {
		case err == nil:
			return rc, nil
		case errors.As(err, &apiErr) && (apiErr.Name == "BlobNotFound" || apiErr.Name == "RepoNotFound" || apiErr.StatusCode == 404):
			return nil, fmt.Errorf("%w: %w", ErrBlobNotFound, err)
		case attempt == 0 && errors.As(err, &apiErr) && (apiErr.StatusCode == 401 || strings.Contains(apiErr.Name, "Token") ||
			strings.Contains(apiErr.Name, "Credential")):
			continue // a cached credential the PDS no longer takes: once more with a new one
		default:
			return nil, err
		}
	}
}

// space returns a client for space holding a credential with at least
// credentialMargin left, exchanging a new one if needed or if fresh.
func (ix *Indexer) space(ctx context.Context, space string, fresh bool) (*spaces.Space, error) {
	ix.mu.Lock()
	c, ok := ix.spaceCreds[space]
	ix.mu.Unlock()
	if ok && !fresh && ix.now().Before(c.exp.Add(-credentialMargin)) {
		return c.s, nil
	}
	s, exp, err := ix.exchange(ctx, space)
	if err != nil {
		return nil, err
	}
	ix.mu.Lock()
	ix.spaceCreds[space] = cachedSpace{s, exp}
	ix.mu.Unlock()
	return s, nil
}

// exchangeCredential gets the group account's delegation for space and
// trades it for a space credential bound to a new key.
func (ix *Indexer) exchangeCredential(ctx context.Context, space string) (*spaces.Space, time.Time, error) {
	if ix.spaces == nil {
		return nil, time.Time{}, errNoDirectory
	}
	ref, err := syntax.ParseSpaceRef(space)
	if err != nil {
		return nil, time.Time{}, err
	}
	deleg, err := ix.delegation(ctx, space)
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("delegation: %w", err)
	}
	key, err := atcrypto.GeneratePrivateKeyP256()
	if err != nil {
		return nil, time.Time{}, err
	}
	cred, err := ix.spaces.ExchangeCredential(ctx, ref, deleg, key, spaces.CredentialExchangeOptions{})
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("credential: %w", err)
	}
	exp, err := tokenExpiry(cred.Token())
	if err != nil {
		// Unknown lifetime: use it for one request and exchange again next time.
		exp = ix.now()
	}
	return ix.spaces.Space(ref, cred), exp, nil
}

// tokenExpiry reads a JWT's exp claim, without checking its signature (the
// PDS that issued it checks that).
func tokenExpiry(token string) (time.Time, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return time.Time{}, errors.New("not a JWT")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return time.Time{}, err
	}
	var claims struct {
		Exp int64 `json:"exp"`
	}
	if err := json.Unmarshal(raw, &claims); err != nil {
		return time.Time{}, err
	}
	if claims.Exp == 0 {
		return time.Time{}, errors.New("no exp claim")
	}
	return time.Unix(claims.Exp, 0), nil
}

package signin

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/coreos/go-oidc/v3/oidc"
)

// ErrInvalidToken means the ID token can't be used to sign in.
var ErrInvalidToken = errors.New("invalid ID token")

// Claims are the ID-token fields sign-in uses.
type Claims struct {
	Subject   string `json:"sub"`
	Email     string `json:"email"`
	GivenName string `json:"given_name"`
	Name      string `json:"name"`
}

// Verifier checks an ID token and returns its claims.
type Verifier interface {
	Verify(ctx context.Context, rawIDToken string) (*Claims, error)
}

// OIDCVerifier verifies ID tokens from one OpenID provider for a set of
// accepted client IDs (audiences).
type OIDCVerifier struct {
	verifier  *oidc.IDTokenVerifier
	audiences []string
}

// GoogleKeysURL is where Google publishes its ID-token signing keys.
const GoogleKeysURL = "https://www.googleapis.com/oauth2/v3/certs"

// NewGoogleVerifier accepts Google ID tokens issued to any of audiences. ctx
// bounds background key fetches; pass a context that lives as long as the
// server.
func NewGoogleVerifier(ctx context.Context, audiences []string) *OIDCVerifier {
	return NewOIDCVerifier("https://accounts.google.com", oidc.NewRemoteKeySet(ctx, GoogleKeysURL), audiences)
}

// AppleKeysURL is where Apple publishes its identity-token signing keys.
const AppleKeysURL = "https://appleid.apple.com/auth/keys"

// NewAppleVerifier accepts Sign in with Apple identity tokens issued to any
// of audiences (the app's bundle ID). ctx is as for NewGoogleVerifier.
func NewAppleVerifier(ctx context.Context, audiences []string) *OIDCVerifier {
	return NewOIDCVerifier("https://appleid.apple.com", oidc.NewRemoteKeySet(ctx, AppleKeysURL), audiences)
}

// NewOIDCVerifier is NewGoogleVerifier with the issuer and keys spelled out.
func NewOIDCVerifier(issuer string, keys oidc.KeySet, audiences []string) *OIDCVerifier {
	// The audience is checked below against several client IDs; go-oidc's own
	// check takes only one.
	v := oidc.NewVerifier(issuer, keys, &oidc.Config{SkipClientIDCheck: true})
	return &OIDCVerifier{verifier: v, audiences: audiences}
}

func (o *OIDCVerifier) Verify(ctx context.Context, raw string) (*Claims, error) {
	tok, err := o.verifier.Verify(ctx, raw)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidToken, err)
	}
	if !slices.ContainsFunc(tok.Audience, func(a string) bool { return slices.Contains(o.audiences, a) }) {
		return nil, fmt.Errorf("%w: audience %v not accepted", ErrInvalidToken, tok.Audience)
	}
	var c Claims
	if err := tok.Claims(&c); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidToken, err)
	}
	if c.Subject == "" {
		return nil, fmt.Errorf("%w: no subject", ErrInvalidToken)
	}
	return &c, nil
}

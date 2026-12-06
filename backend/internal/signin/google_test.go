package signin

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4"
)

const webClient = "web-client.apps.googleusercontent.com"

type tokenFactory struct{ key *rsa.PrivateKey }

func (f tokenFactory) sign(t *testing.T, claims map[string]any) string {
	t.Helper()
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: f.key}, nil)
	if err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(claims)
	obj, err := signer.Sign(payload)
	if err != nil {
		t.Fatal(err)
	}
	s, err := obj.CompactSerialize()
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func googleClaims(overrides map[string]any) map[string]any {
	c := map[string]any{
		"iss": "https://accounts.google.com", "aud": webClient, "sub": "1234567890",
		"email": "alice@example.com", "given_name": "Alice",
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Hour).Unix(),
	}
	for k, v := range overrides {
		c[k] = v
	}
	return c
}

func TestOIDCVerifier(t *testing.T) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	good, forged := tokenFactory{key}, tokenFactory{other}
	v := NewOIDCVerifier("https://accounts.google.com", &oidc.StaticKeySet{PublicKeys: []crypto.PublicKey{key.Public()}}, []string{webClient})
	ctx := context.Background()

	c, err := v.Verify(ctx, good.sign(t, googleClaims(nil)))
	if err != nil || c.Subject != "1234567890" || c.GivenName != "Alice" {
		t.Fatalf("valid token: %+v, %v", c, err)
	}
	// Google sometimes omits the scheme in iss.
	if _, err := v.Verify(ctx, good.sign(t, googleClaims(map[string]any{"iss": "accounts.google.com"}))); err != nil {
		t.Fatalf("schemeless issuer: %v", err)
	}
	for name, tok := range map[string]string{
		"wrong audience": good.sign(t, googleClaims(map[string]any{"aud": "someone-else.apps.googleusercontent.com"})),
		"expired":        good.sign(t, googleClaims(map[string]any{"exp": time.Now().Add(-time.Hour).Unix()})),
		"wrong issuer":   good.sign(t, googleClaims(map[string]any{"iss": "https://evil.example"})),
		"forged":         forged.sign(t, googleClaims(nil)),
		"no subject":     good.sign(t, googleClaims(map[string]any{"sub": ""})),
		"garbage":        "not.a.jwt",
	} {
		if _, err := v.Verify(ctx, tok); !errors.Is(err, ErrInvalidToken) {
			t.Errorf("%s: err = %v, want ErrInvalidToken", name, err)
		}
	}
}

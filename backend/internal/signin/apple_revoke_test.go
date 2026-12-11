package signin

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

type subjectVerifier map[string]string // identity token -> subject

func (v subjectVerifier) Verify(_ context.Context, raw string) (*Claims, error) {
	if s, ok := v[raw]; ok {
		return &Claims{Subject: s}, nil
	}
	return nil, ErrInvalidToken
}

// fakeApple serves /auth/token and /auth/revoke and records what it got.
func fakeApple(t *testing.T, key *ecdsa.PrivateKey) (*httptest.Server, *[]string) {
	var revoked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		// The client secret must be a JWT signed with the key, for the app.
		tok, err := jwt.ParseSigned(r.PostForm.Get("client_secret"), []jose.SignatureAlgorithm{jose.ES256})
		var c jwt.Claims
		if err != nil || tok.Claims(&key.PublicKey, &c) != nil || c.Issuer != "TEAM" || c.Subject != "social.bspoke" ||
			tok.Headers[0].KeyID != "KEY" || r.PostForm.Get("client_id") != "social.bspoke" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_client"})
			return
		}
		switch r.URL.Path {
		case "/auth/token":
			if r.PostForm.Get("code") != "good-code" || r.PostForm.Get("grant_type") != "authorization_code" {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_grant"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"access_token": "at", "refresh_token": "rt", "id_token": "id-of-alice"})
		case "/auth/revoke":
			revoked = append(revoked, r.PostForm.Get("token")+"/"+r.PostForm.Get("token_type_hint"))
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &revoked
}

func newTestRevoker(t *testing.T) (*AppleRevoker, *[]string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	a, err := NewAppleRevoker("TEAM", "KEY", "social.bspoke", pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}),
		subjectVerifier{"id-of-alice": "alice-sub"})
	if err != nil {
		t.Fatal(err)
	}
	srv, revoked := fakeApple(t, key)
	a.BaseURL = srv.URL
	return a, revoked
}

func TestAppleRevoke(t *testing.T) {
	a, revoked := newTestRevoker(t)
	if err := a.Revoke(context.Background(), "good-code", "alice-sub"); err != nil {
		t.Fatal(err)
	}
	if len(*revoked) != 1 || (*revoked)[0] != "rt/refresh_token" {
		t.Fatalf("revoked = %v; want the refresh token", *revoked)
	}
}

func TestAppleRevokeRefusals(t *testing.T) {
	a, revoked := newTestRevoker(t)
	if err := a.Revoke(context.Background(), "used-code", "alice-sub"); err == nil {
		t.Fatal("a code Apple refuses should fail")
	}
	// A code for another Apple ID mustn't revoke that one.
	if err := a.Revoke(context.Background(), "good-code", "someone-else"); err == nil {
		t.Fatal("a code for a different Apple ID should fail")
	}
	if len(*revoked) != 0 {
		t.Fatalf("revoked %v", *revoked)
	}
}

package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/atcrypto"
	"github.com/bluesky-social/indigo/atproto/auth"
	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"golang.org/x/time/rate"

	"github.com/adhurjaty/bspoke/backend/internal/didweb"
	"github.com/adhurjaty/bspoke/backend/internal/ratelimit"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
)

const (
	host    = "api.bspoke.social"
	alice   = syntax.DID("did:plc:alice0000000000000000000")
	bob     = syntax.DID("did:plc:bob000000000000000000000") // hosted by Bluesky
	getHome = "social.bspoke.feed.getHome"
	other   = "social.bspoke.feed.other"
)

type fakeDB struct{ err error }

func (f fakeDB) Ping(context.Context) error { return f.err }

type fixture struct {
	srv *Server
	key *atcrypto.PrivateKeyK256
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	key, err := atcrypto.GeneratePrivateKeyK256()
	if err != nil {
		t.Fatal(err)
	}
	pub, err := key.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	dir := identity.NewMockDirectory()
	keys := map[string]identity.VerificationMethod{"atproto": {Type: "Multikey", PublicKeyMultibase: pub.Multibase()}}
	dir.Insert(identity.Identity{
		DID: alice, Handle: "alice.bspoke.social", Keys: keys,
		Services: map[string]identity.ServiceEndpoint{"atproto_pds": {Type: "AtprotoPersonalDataServer", URL: "https://pds.bspoke.social"}},
	})
	dir.Insert(identity.Identity{
		DID: bob, Handle: "bob.bsky.social", Keys: keys,
		Services: map[string]identity.ServiceEndpoint{"atproto_pds": {Type: "AtprotoPersonalDataServer", URL: "https://morel.us-east.host.bsky.network"}},
	})
	v := &auth.ServiceAuthValidator{Audience: didweb.Audience(host), Dir: dir}
	srv := New(host, "test", fakeDB{}, v, serviceauth.RejectBlueskyHosted(dir))
	for _, m := range []string{getHome, other} {
		srv.HandleXRPC("GET", m, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			did, _ := serviceauth.DID(r.Context())
			writeJSON(w, http.StatusOK, map[string]string{"did": did.String()})
		}))
	}
	return fixture{srv, key}
}

func (f fixture) token(t *testing.T, key atcrypto.PrivateKey, aud string, ttl time.Duration, lxm string) string {
	t.Helper()
	return f.tokenFor(t, alice, key, aud, ttl, lxm)
}

func (f fixture) tokenFor(t *testing.T, iss syntax.DID, key atcrypto.PrivateKey, aud string, ttl time.Duration, lxm string) string {
	t.Helper()
	nsid := syntax.NSID(lxm)
	tok, err := auth.SignServiceAuth(iss, aud, ttl, &nsid, key)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func (f fixture) call(method, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", "/xrpc/"+method, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	f.srv.ServeHTTP(rec, req)
	return rec
}

// withClaim re-encodes the token's payload with one claim changed, keeping the
// original signature.
func withClaim(t *testing.T, tok, claim string, value any) string {
	t.Helper()
	parts := strings.Split(tok, ".")
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	var claims map[string]any
	if err := json.Unmarshal(raw, &claims); err != nil {
		t.Fatal(err)
	}
	claims[claim] = value
	raw, _ = json.Marshal(claims)
	parts[1] = base64.RawURLEncoding.EncodeToString(raw)
	return strings.Join(parts, ".")
}

func TestServiceAuth(t *testing.T) {
	f := newFixture(t)
	aud := didweb.Audience(host)
	valid := f.token(t, f.key, aud, time.Minute, getHome)

	t.Run("valid token", func(t *testing.T) {
		rec := f.call(getHome, valid)
		if rec.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rec.Code, rec.Body)
		}
		var body map[string]string
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if body["did"] != alice.String() {
			t.Fatalf("handler saw DID %q, want %q", body["did"], alice)
		}
	})

	otherKey, err := atcrypto.GeneratePrivateKeyK256()
	if err != nil {
		t.Fatal(err)
	}
	sig := strings.Split(valid, ".")
	sig[2] = strings.Map(func(r rune) rune {
		if r == 'A' {
			return 'B'
		}
		return 'A'
	}, sig[2][:1]) + sig[2][1:]

	rejected := []struct {
		name, method, token string
	}{
		{"no token", getHome, ""},
		{"expired", getHome, f.token(t, f.key, aud, -time.Minute, getHome)},
		{"tampered payload: lxm changed", other, withClaim(t, valid, "lxm", other)},
		{"tampered payload: exp extended", getHome, withClaim(t, f.token(t, f.key, aud, -time.Minute, getHome), "exp", time.Now().Add(time.Hour).Unix())},
		{"tampered signature", getHome, strings.Join(sig, ".")},
		{"signed by another key", getHome, f.token(t, otherKey, aud, time.Minute, getHome)},
		{"wrong audience", getHome, f.token(t, f.key, "did:web:api.bspoke.social", time.Minute, getHome)},
		{"token for another method", other, valid},
		{"not a JWT", getHome, "garbage"},
	}
	for _, tc := range rejected {
		t.Run(tc.name, func(t *testing.T) {
			rec := f.call(tc.method, tc.token)
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("status %d, want 401: %s", rec.Code, rec.Body)
			}
			if rec.Header().Get("WWW-Authenticate") != "Bearer" {
				t.Fatal("missing WWW-Authenticate")
			}
		})
	}

	t.Run("Bluesky-hosted account", func(t *testing.T) {
		rec := f.call(getHome, f.tokenFor(t, bob, f.key, aud, time.Minute, getHome))
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "AccountHostUnsupported") {
			t.Fatalf("status %d, want 403 AccountHostUnsupported: %s", rec.Code, rec.Body)
		}
	})

	t.Run("unknown method", func(t *testing.T) {
		if rec := f.call("social.bspoke.nope", valid); rec.Code != http.StatusNotImplemented {
			t.Fatalf("status %d, want 501", rec.Code)
		}
	})
}

func TestDIDDocument(t *testing.T) {
	rec := httptest.NewRecorder()
	newFixture(t).srv.ServeHTTP(rec, httptest.NewRequest("GET", "/.well-known/did.json", nil))
	var doc struct {
		ID      string `json:"id"`
		Service []struct {
			ID, Type, ServiceEndpoint string
		} `json:"service"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	if doc.ID != "did:web:api.bspoke.social" || len(doc.Service) != 1 ||
		doc.Service[0].ID != "#bspoke_api" || doc.Service[0].ServiceEndpoint != "https://api.bspoke.social" {
		t.Fatalf("unexpected DID document: %s", rec.Body)
	}
}

func TestHealth(t *testing.T) {
	for _, tc := range []struct {
		name string
		db   fakeDB
		want int
	}{
		{"database up", fakeDB{}, http.StatusOK},
		{"database down", fakeDB{errors.New("down")}, http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := New(host, "v1", tc.db, nil, nil)
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, httptest.NewRequest("GET", "/health", nil))
			if rec.Code != tc.want || !strings.Contains(rec.Body.String(), `"version":"v1"`) {
				t.Fatalf("status %d body %s", rec.Code, rec.Body)
			}
		})
	}
}

func TestHealthChecks(t *testing.T) {
	srv := New(host, "v1", fakeDB{}, nil, nil)
	problem := ""
	srv.AddCheck("indexer", func(context.Context) (any, string) { return map[string]int{"cursor": 7}, problem })
	get := func() (int, map[string]any) {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest("GET", "/health", nil))
		var body map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		return rec.Code, body
	}
	code, body := get()
	if code != http.StatusOK || body["status"] != "ok" || body["checks"].(map[string]any)["indexer"].(map[string]any)["cursor"] != 7.0 {
		t.Fatalf("healthy: %d %v", code, body)
	}
	problem = "indexer stream down"
	if code, body = get(); code != http.StatusServiceUnavailable || body["status"] != "indexer stream down" {
		t.Fatalf("with a problem: %d %v", code, body)
	}
}

// M5 T5: a burst of bad tokens from one IP gets 429 once its failures run
// out, while a valid caller on another IP keeps working.
func TestFailedAuthLimit(t *testing.T) {
	f := newFixture(t)
	pub, _ := f.key.PublicKey()
	dir := identity.NewMockDirectory()
	dir.Insert(identity.Identity{
		DID: alice, Handle: "alice.bspoke.social",
		Keys:     map[string]identity.VerificationMethod{"atproto": {Type: "Multikey", PublicKeyMultibase: pub.Multibase()}},
		Services: map[string]identity.ServiceEndpoint{"atproto_pds": {Type: "AtprotoPersonalDataServer", URL: "https://pds.bspoke.social"}},
	})
	v := &auth.ServiceAuthValidator{Audience: didweb.Audience(host), Dir: dir}
	srv := New(host, "test", fakeDB{}, v, nil, serviceauth.WithFailureLimit(ratelimit.NewFailures(rate.Every(time.Hour), 3)))
	srv.HandleXRPC("GET", getHome, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{})
	}))
	good := f.token(t, f.key, didweb.Audience(host), time.Minute, getHome)
	call := func(ip, token string) int {
		req := httptest.NewRequest("GET", "/xrpc/"+getHome, nil)
		req.Header.Set("X-Forwarded-For", ip)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		return rec.Code
	}
	// Valid calls cost nothing.
	for range 5 {
		if code := call("203.0.113.1", good); code != http.StatusOK {
			t.Fatalf("valid call: %d", code)
		}
	}
	for i, want := range []int{401, 401, 401, 429, 429} {
		if code := call("203.0.113.1", good+"x"); code != want {
			t.Fatalf("bad token %d: %d, want %d", i+1, code, want)
		}
	}
	if code := call("203.0.113.1", good); code != http.StatusTooManyRequests {
		t.Fatalf("valid token from the blocked IP: %d, want 429", code)
	}
	if code := call("198.51.100.7", good); code != http.StatusOK {
		t.Fatalf("valid caller on another IP: %d, want 200", code)
	}
}

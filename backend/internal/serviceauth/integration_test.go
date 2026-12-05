package serviceauth_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/auth"

	"github.com/adhurjaty/friend-organizer/backend/internal/didweb"
	"github.com/adhurjaty/friend-organizer/backend/internal/serviceauth"
)

// TestRealPDSToken gets a service-auth token from a real PDS and checks it
// through the middleware, resolving the caller's DID with NewDirectory. Runs
// against the compose stack when TEST_PDS_URL is set:
//
//	TEST_PDS_URL=http://localhost:2583 TEST_PLC_URL=http://localhost:2582 \
//	TEST_PDS_ADMIN_PASSWORD=dev-admin-password go test ./internal/serviceauth
func TestRealPDSToken(t *testing.T) {
	pds := os.Getenv("TEST_PDS_URL")
	if pds == "" {
		t.Skip("TEST_PDS_URL not set")
	}
	const host, method = "localhost:8080", "social.bspoke.feed.getHome"

	var invite struct{ Code string }
	post(t, pds, "com.atproto.server.createInviteCode", "admin:"+os.Getenv("TEST_PDS_ADMIN_PASSWORD"), map[string]any{"useCount": 1}, &invite)
	name := fmt.Sprintf("sa%d", time.Now().UnixNano()%1e9)
	var acct struct{ DID, AccessJwt string }
	post(t, pds, "com.atproto.server.createAccount", "", map[string]any{
		"handle": name + ".test", "email": name + "@example.test", "password": "integration-pass", "inviteCode": invite.Code,
	}, &acct)

	q := url.Values{"aud": {didweb.Audience(host)}, "lxm": {method}}
	req, _ := http.NewRequest("GET", pds+"/xrpc/com.atproto.server.getServiceAuth?"+q.Encode(), nil)
	req.Header.Set("Authorization", "Bearer "+acct.AccessJwt)
	var sa struct{ Token string }
	do(t, req, &sa)

	v := &auth.ServiceAuthValidator{Audience: didweb.Audience(host), Dir: serviceauth.NewDirectory(os.Getenv("TEST_PLC_URL"), "bspoke-test")}
	h := serviceauth.Middleware(v)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		did, _ := serviceauth.DID(r.Context())
		_, _ = w.Write([]byte(did))
	}))
	call := func(path, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	if rec := call("/xrpc/"+method, sa.Token); rec.Code != 200 || rec.Body.String() != acct.DID {
		t.Fatalf("real token: status %d body %q, want 200 %q", rec.Code, rec.Body, acct.DID)
	}
	if rec := call("/xrpc/social.bspoke.feed.other", sa.Token); rec.Code != 401 {
		t.Fatalf("real token on another method: status %d, want 401", rec.Code)
	}
}

func post(t *testing.T, pds, method, basic string, in, out any) {
	t.Helper()
	body, _ := json.Marshal(in)
	req, _ := http.NewRequest("POST", pds+"/xrpc/"+method, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if basic != "" {
		user, pass, _ := bytes.Cut([]byte(basic), []byte(":"))
		req.SetBasicAuth(string(user), string(pass))
	}
	do(t, req, out)
}

func do(t *testing.T, req *http.Request, out any) {
	t.Helper()
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		var e map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&e)
		t.Fatalf("%s: %d %v", req.URL.Path, resp.StatusCode, e)
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		t.Fatal(err)
	}
}

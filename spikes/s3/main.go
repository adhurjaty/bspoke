// Command s3 is throwaway spike code for M0 spike S3: the custodial sign-in
// bridge for Apple/Google users.
//
//	s3 -sub <provider subject>
//
// It plays both sides:
//
// Backend (bridge):
//  1. Derive the account password as HMAC-SHA256(bridge secret, "password:apple:"+sub).
//     Nothing per-user is stored, and any device can get a new session
//     without revoking the others (an admin password reset would revoke every
//     refresh token).
//  2. If no account exists for the subject, create one with an admin-minted
//     invite code; otherwise sign in. Return the session to the "app".
//
// App:
//  3. (Group admin s1a adds the new account to the S1 test space.)
//  4. Write a chat message to the space with the custodial session.
//  5. Get a service-auth JWT for our backend and validate it the way the
//     backend will (resolve the DID, check the signature, aud and lxm).
//  6. Second device: sign in again, check both sessions still work (refresh
//     the first), write from the second.
//
// Real Apple/Google ID-token verification is T9, not part of this spike; the
// subject here is a stand-in. Secrets come from the environment and
// ~/.config/bspoke; nothing is printed.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/bluesky-social/indigo/atproto/auth"
	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
)

const (
	pdsURL       = "https://pds.bspoke.social"
	space        = "at:space/did:plc:4l47hjzcimnaw32hda3bszem/social.bspoke.group/s1-test"
	collection   = "social.bspoke.chat.message"
	backendDID   = "did:web:api.bspoke.social"
	feedMethod   = "social.bspoke.feed.getHome"
	handleSuffix = ".bspoke.social"
)

type session struct {
	DID        string `json:"did"`
	Handle     string `json:"handle"`
	AccessJwt  string `json:"accessJwt"`
	RefreshJwt string `json:"refreshJwt"`
}

func main() {
	log.SetFlags(log.Ltime)
	home, _ := os.UserHomeDir()
	cfg := filepath.Join(home, ".config", "bspoke")
	sub := flag.String("sub", "", "stand-in Apple/Google subject")
	flag.Parse()
	if *sub == "" {
		log.Fatal("usage: s3 -sub <subject>")
	}
	adminPassword := os.Getenv("PDS_ADMIN_PASSWORD")
	if adminPassword == "" {
		log.Fatal("PDS_ADMIN_PASSWORD must be set (the backend holds it as a secret)")
	}
	bridgeSecret, err := os.ReadFile(filepath.Join(cfg, "bridge-secret"))
	if err != nil {
		log.Fatalf("bridge secret: %v", err)
	}
	accounts, err := loadEnv(filepath.Join(cfg, "test-accounts.env"))
	if err != nil {
		log.Fatalf("accounts: %v", err)
	}
	ctx := context.Background()

	// --- Backend: sign-in bridge ---
	password := derivePassword(bridgeSecret, "apple:"+*sub)
	handle := deriveHandle(bridgeSecret, "apple:"+*sub)
	dev1, created, err := bridgeSignIn(ctx, adminPassword, handle, password)
	must(err, "bridge sign-in")
	log.Printf("backend: %s account %s (%s), returned session to app", map[bool]string{true: "created", false: "signed in to existing"}[created], dev1.Handle, dev1.DID)

	// --- Group admin adds the member (in the app, the admin's client does this) ---
	admin, err := createSession(ctx, accounts["S1A_HANDLE"], accounts["S1A_PASSWORD"])
	must(err, "s1a session")
	members := []map[string]any{
		{"did": accounts["S1A_DID"], "read": true, "write": true},
		{"did": accounts["S1B_DID"], "read": true, "write": true},
		{"did": "did:plc:drcdthxdy4o6a2qaklkfak6g", "read": true, "write": false},
		{"did": dev1.DID, "read": true, "write": true},
	}
	must(xrpc(ctx, "POST", "com.atproto.memberspace.putMembers", admin.AccessJwt, map[string]any{"space": space, "members": members}, nil), "putMembers")
	log.Printf("group admin: added %s to s1-test with write access", dev1.Handle)

	// --- App, device 1: space write with the custodial session ---
	uri, err := writeMessage(ctx, dev1, "hello from a custodial (Apple) account, device 1")
	must(err, "device 1 createRecord")
	log.Printf("app (device 1): space write OK: %s", uri)

	// --- App: service auth for our backend, validated as the backend will ---
	var sa struct {
		Token string `json:"token"`
	}
	q := url.Values{"aud": {backendDID}, "lxm": {feedMethod}, "exp": {fmt.Sprint(time.Now().Add(60 * time.Second).Unix())}}
	must(xrpc(ctx, "GET", "com.atproto.server.getServiceAuth?"+q.Encode(), dev1.AccessJwt, nil, &sa), "getServiceAuth")
	validator := auth.ServiceAuthValidator{Audience: backendDID, Dir: identity.DefaultDirectory(), TimestampLeeway: 5 * time.Second}
	lxm := syntax.NSID(feedMethod)
	who, err := validator.Validate(ctx, sa.Token, &lxm)
	must(err, "validate service auth")
	if who.String() != dev1.DID {
		log.Fatalf("service auth issuer %s != %s", who, dev1.DID)
	}
	log.Printf("app: getServiceAuth OK; backend validated token for %s (aud=%s, lxm=%s)", who, backendDID, feedMethod)
	wrong := syntax.NSID("social.bspoke.feed.other")
	if _, err := validator.Validate(ctx, sa.Token, &wrong); err == nil {
		log.Fatal("token accepted for the wrong lxm")
	}
	log.Printf("backend: same token correctly rejected for a different method")

	// --- Second device: new session without revoking the first ---
	dev2, _, err := bridgeSignIn(ctx, adminPassword, handle, password)
	must(err, "device 2 sign-in")
	refreshed, err := refresh(ctx, dev1.RefreshJwt)
	must(err, "device 1 refresh after device 2 sign-in")
	_, err = writeMessage(ctx, dev2, "hello from the same account, device 2")
	must(err, "device 2 createRecord")
	_, err = writeMessage(ctx, refreshed, "device 1 still works after device 2 signed in")
	must(err, "device 1 createRecord after refresh")
	log.Printf("second device: signed in, wrote; device 1 refreshed its session and wrote again")
	log.Printf("S3 checks passed")
}

func derivePassword(secret []byte, subject string) string {
	m := hmac.New(sha256.New, secret)
	m.Write([]byte("password:" + subject))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// deriveHandle stands in for D2's "suggested, editable" handle.
func deriveHandle(secret []byte, subject string) string {
	m := hmac.New(sha256.New, secret)
	m.Write([]byte("handle:" + subject))
	return "u-" + hex.EncodeToString(m.Sum(nil))[:8] + handleSuffix
}

// bridgeSignIn signs in to the account for this subject, creating it first if
// needed. A real backend looks the subject up in its own table instead of
// trying to sign in.
func bridgeSignIn(ctx context.Context, adminPassword, handle, password string) (*session, bool, error) {
	if s, err := createSession(ctx, handle, password); err == nil {
		return s, false, nil
	}
	var inv struct {
		Code string `json:"code"`
	}
	if err := xrpcAdmin(ctx, adminPassword, "com.atproto.server.createInviteCode", map[string]any{"useCount": 1}, &inv); err != nil {
		return nil, false, fmt.Errorf("invite: %w", err)
	}
	var s session
	body := map[string]any{
		"handle": handle, "password": password, "inviteCode": inv.Code,
		// Apple may hide the user's email; a placeholder keeps the account valid.
		"email": strings.TrimSuffix(handle, handleSuffix) + "@users.bspoke.social",
	}
	if err := xrpc(ctx, "POST", "com.atproto.server.createAccount", "", body, &s); err != nil {
		return nil, false, fmt.Errorf("createAccount: %w", err)
	}
	return &s, true, nil
}

func writeMessage(ctx context.Context, s *session, text string) (string, error) {
	var out struct {
		URI string `json:"uri"`
	}
	err := xrpc(ctx, "POST", "com.atproto.space.createRecord", s.AccessJwt, map[string]any{
		"space": space, "repo": s.DID, "collection": collection,
		"record": map[string]any{"$type": collection, "text": text, "topic": "general", "createdAt": time.Now().UTC().Format("2006-01-02T15:04:05.000Z")},
	}, &out)
	return out.URI, err
}

func createSession(ctx context.Context, id, password string) (*session, error) {
	var s session
	err := xrpc(ctx, "POST", "com.atproto.server.createSession", "", map[string]string{"identifier": id, "password": password}, &s)
	return &s, err
}

func refresh(ctx context.Context, refreshJwt string) (*session, error) {
	var s session
	err := xrpc(ctx, "POST", "com.atproto.server.refreshSession", refreshJwt, nil, &s)
	return &s, err
}

func xrpcAdmin(ctx context.Context, adminPassword, method string, in, out any) error {
	return do(ctx, "POST", method, "Basic "+base64.StdEncoding.EncodeToString([]byte("admin:"+adminPassword)), in, out)
}

func xrpc(ctx context.Context, httpMethod, path, token string, in, out any) error {
	h := ""
	if token != "" {
		h = "Bearer " + token
	}
	return do(ctx, httpMethod, path, h, in, out)
}

func do(ctx context.Context, httpMethod, path, authz string, in, out any) error {
	var body bytes.Buffer
	if in != nil {
		if err := json.NewEncoder(&body).Encode(in); err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, httpMethod, pdsURL+"/xrpc/"+path, &body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if authz != "" {
		req.Header.Set("Authorization", authz)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		var e struct{ Error, Message string }
		_ = json.NewDecoder(resp.Body).Decode(&e)
		return fmt.Errorf("%s: %d %s %s", strings.SplitN(path, "?", 2)[0], resp.StatusCode, e.Error, e.Message)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func must(err error, what string) {
	if err != nil {
		log.Fatalf("FAIL %s: %v", what, err)
	}
}

func loadEnv(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if k, v, ok := strings.Cut(strings.TrimSpace(sc.Text()), "="); ok {
			out[k] = v
		}
	}
	return out, sc.Err()
}

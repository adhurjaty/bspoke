package main

// OAuth for the reader test: a localhost development client (public, no
// client metadata to host) that signs in a Bluesky-hosted member and saves
// the session to a private file, so `s1 sync -grant me` can get delegation
// tokens from that member's own PDS without a browser.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"sync"

	"github.com/bluesky-social/indigo/atproto/auth/oauth"
	"github.com/bluesky-social/indigo/atproto/syntax"
)

const callbackAddr = "127.0.0.1:8765"

// Whole-space read on our space type, any authority. Nothing else: no repo,
// rpc or write scopes.
var readerScopes = []string{"atproto", "space:" + spaceType + "?authority=*&action=read"}

func oauthApp(sessionFile string) *oauth.ClientApp {
	cfg := oauth.NewLocalhostConfig("http://"+callbackAddr+"/oauth/callback", readerScopes)
	return oauth.NewClientApp(&cfg, &fileStore{MemStore: oauth.NewMemStore(), path: sessionFile})
}

// login runs the browser flow once and saves the resulting session.
func login(ctx context.Context, identifier, sessionFile string) error {
	app := oauthApp(sessionFile)
	redirect, err := app.StartAuthFlow(ctx, identifier)
	if err != nil {
		return fmt.Errorf("start auth flow: %w", err)
	}
	ln, err := net.Listen("tcp", callbackAddr)
	if err != nil {
		return err
	}
	done := make(chan error, 1)
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/oauth/callback" {
			http.NotFound(w, r)
			return
		}
		sess, err := app.ProcessCallback(r.Context(), r.URL.Query())
		if err != nil {
			http.Error(w, "sign-in failed; see terminal", http.StatusBadRequest)
			done <- fmt.Errorf("callback: %w", err)
			return
		}
		fmt.Fprintln(w, "Signed in. You can close this tab and return to the terminal.")
		log.Printf("login: signed in %s; granted scopes: %v", sess.AccountDID, sess.Scopes)
		done <- nil
	})}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	fmt.Printf("\nOpen this URL to sign in as %s:\n\n%s\n\n", identifier, redirect)
	_ = exec.Command("open", redirect).Start()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// delegationFromSaved resumes the saved session and asks the member's own PDS
// for a delegation token for the space.
func delegationFromSaved(ctx context.Context, sessionFile string, ref syntax.SpaceRef) (string, error) {
	app := oauthApp(sessionFile)
	saved, err := readSaved(sessionFile)
	if err != nil {
		return "", err
	}
	sess, err := app.ResumeSession(ctx, saved.AccountDID, saved.SessionID)
	if err != nil {
		return "", fmt.Errorf("resume session: %w", err)
	}
	u := sess.Data.HostURL + "/xrpc/com.atproto.space.getDelegationToken?" + url.Values{"space": {string(ref)}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return "", err
	}
	resp, err := sess.DoWithAuth(http.DefaultClient, req, syntax.NSID("com.atproto.space.getDelegationToken"))
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var out struct {
		Token          string `json:"token"`
		Error, Message string
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if resp.StatusCode != http.StatusOK || out.Token == "" {
		return "", fmt.Errorf("getDelegationToken at %s: %d %s %s", sess.Data.HostURL, resp.StatusCode, out.Error, out.Message)
	}
	return out.Token, nil
}

// logout revokes the saved session at the member's auth server and deletes it.
func logout(ctx context.Context, sessionFile string) error {
	app := oauthApp(sessionFile)
	saved, err := readSaved(sessionFile)
	if err != nil {
		return err
	}
	if err := app.Logout(ctx, saved.AccountDID, saved.SessionID); err != nil {
		return fmt.Errorf("logout: %w", err)
	}
	if _, err := os.Stat(sessionFile); err == nil {
		return os.Remove(sessionFile)
	}
	return nil
}

// fileStore keeps auth requests in memory (they only live during login) and
// persists the one saved session to a mode-0600 file.
type fileStore struct {
	*oauth.MemStore
	path string
	mu   sync.Mutex
}

func (s *fileStore) GetSession(_ context.Context, did syntax.DID, sessionID string) (*oauth.ClientSessionData, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, err := readSaved(s.path)
	if err != nil {
		return nil, err
	}
	if sess.AccountDID != did || sess.SessionID != sessionID {
		return nil, errors.New("session not found")
	}
	return sess, nil
}

func (s *fileStore) SaveSession(_ context.Context, sess oauth.ClientSessionData) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := json.Marshal(sess)
	if err != nil {
		return err
	}
	return os.WriteFile(s.path, raw, 0o600)
}

func (s *fileStore) DeleteSession(context.Context, syntax.DID, string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return os.Remove(s.path)
}

func readSaved(path string) (*oauth.ClientSessionData, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("no saved session (run `s1 login` first): %w", err)
	}
	var sess oauth.ClientSessionData
	if err := json.Unmarshal(raw, &sess); err != nil {
		return nil, err
	}
	return &sess, nil
}

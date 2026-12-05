// Command s1 is throwaway spike code for M0 spike S1: does a memberspace on
// our self-hosted PDS sync end to end through jetstream-spaces?
//
//	s1 sync                 run the app side: catalogue + authorization over the
//	                        control WebSocket, and a consumer that prints every
//	                        event and saves its cursor after each batch
//	s1 write [-space ref] <a|b> <text>
//	                        write a chat message to a test space as s1a or s1b
//	s1 login <handle>       OAuth sign-in (browser) for the reader test; saves
//	                        the session to ~/.config/bspoke/s1-oauth-session.json
//	s1 logout               revoke and delete the saved OAuth session
//
// `s1 sync -grant me` answers the daemon's authorization requests with the
// signed-in member's delegation (from their own PDS) instead of s1a's, and
// `-extra-spaces` adds more spaces to the catalogue.
//
// The private sync listener (:3002) is only on the server's container network;
// reach it with an SSH tunnel (see README.md). Account passwords come from
// ~/.config/bspoke/test-accounts.env and are never printed.
//
// Authorization uses the space authority's full-password PDS session to get a
// delegation token. That is spike-only: the spec says apps should not rely on
// password sessions for space methods (OAuth is the supported path).
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/appclient"
	"github.com/bluesky-social/jetstream-spaces/jetstream"
)

const (
	pdsURL     = "https://pds.bspoke.social"
	space      = "at:space/did:plc:4l47hjzcimnaw32hda3bszem/social.bspoke.group/s1-test"
	spaceType  = "social.bspoke.group"
	collection = "social.bspoke.chat.message"
)

func main() {
	log.SetFlags(log.Ltime | log.Lmicroseconds)
	home, _ := os.UserHomeDir()
	cfgDir := filepath.Join(home, ".config", "bspoke")

	fs := flag.NewFlagSet("s1", flag.ExitOnError)
	syncURL := fs.String("sync", "http://127.0.0.1:3002", "private jetstream-spaces root (via SSH tunnel)")
	brokerFile := fs.String("broker-file", filepath.Join(cfgDir, "broker-token"), "shared broker secret file")
	accountsFile := fs.String("accounts", filepath.Join(cfgDir, "test-accounts.env"), "test account credentials")
	cursorFile := fs.String("cursor-file", "s1-cursor.txt", "where the consumer saves its cursor")
	sessionFile := fs.String("session-file", filepath.Join(cfgDir, "s1-oauth-session.json"), "saved OAuth session for the reader test")
	grant := fs.String("grant", "s1a", "which grant authorizes sync: s1a (password session) or me (saved OAuth session)")
	extraSpaces := fs.String("extra-spaces", "", "comma-separated extra space refs to catalogue")
	spaceFlag := fs.String("space", space, "space to write to")

	if len(os.Args) < 2 {
		log.Fatal("usage: s1 sync | s1 write <a|b> <text>")
	}
	cmd := os.Args[1]
	_ = fs.Parse(os.Args[2:])

	accounts, err := loadEnv(*accountsFile)
	if err != nil {
		log.Fatalf("load accounts: %v", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	switch cmd {
	case "write":
		args := fs.Args()
		if len(args) != 2 || (args[0] != "a" && args[0] != "b") {
			log.Fatal("usage: s1 write <a|b> <text>")
		}
		prefix := "S1" + strings.ToUpper(args[0]) + "_"
		uri, err := write(ctx, *spaceFlag, accounts[prefix+"HANDLE"], accounts[prefix+"PASSWORD"], accounts[prefix+"DID"], args[1])
		if err != nil {
			log.Fatalf("write: %v", err)
		}
		fmt.Println(uri)
	case "login":
		if len(fs.Args()) != 1 {
			log.Fatal("usage: s1 login <handle>")
		}
		if err := login(ctx, fs.Args()[0], *sessionFile); err != nil {
			log.Fatalf("login: %v", err)
		}
	case "logout":
		if err := logout(ctx, *sessionFile); err != nil {
			log.Fatal(err)
		}
		log.Print("session revoked and deleted")
	case "sync":
		secret, err := os.ReadFile(*brokerFile)
		if err != nil {
			log.Fatalf("read broker secret: %v", err)
		}
		refs := []string{space}
		if *extraSpaces != "" {
			refs = append(refs, strings.Split(*extraSpaces, ",")...)
		}
		if err := runSync(ctx, *syncURL, strings.TrimSpace(string(secret)), *cursorFile, refs, *grant, *sessionFile, accounts); err != nil && ctx.Err() == nil {
			log.Fatal(err)
		}
	default:
		log.Fatalf("unknown command %q", cmd)
	}
}

// backend is the app side of the control connection: a fixed catalogue and a
// single grant (s1a's password session, or the saved OAuth session).
type backend struct {
	refs        []syntax.SpaceRef
	grant       string
	sessionFile string
	handle      string
	password    string
}

func (b *backend) ListManagedSpaces(context.Context) ([]syntax.SpaceRef, error) {
	return b.refs, nil
}

func (b *backend) Authorize(ctx context.Context, req appclient.AuthorizationRequest, respond func(appclient.Authorization) error) error {
	managed := false
	for _, r := range b.refs {
		managed = managed || r == req.Space
	}
	if !managed {
		return appclient.ErrSpaceNotManaged
	}
	grantID := b.grant + "-grant"
	for _, ex := range req.ExcludeGrantIDs {
		if ex == grantID {
			log.Printf("authorize: %s: daemon excluded %s (authority refused it); no other grant", req.Space, grantID)
			return appclient.ErrNoEligibleGrant
		}
	}
	tok, err := b.delegation(ctx, req.Space)
	if err != nil {
		log.Printf("authorize: %s: %v", req.Space, err)
		return appclient.ErrUnavailable
	}
	log.Printf("authorize: handing the daemon a fresh %s delegation for %s", b.grant, req.Space)
	return respond(appclient.Authorization{DelegationToken: tok, GrantID: grantID})
}

func (b *backend) delegation(ctx context.Context, ref syntax.SpaceRef) (string, error) {
	if b.grant == "me" {
		return delegationFromSaved(ctx, b.sessionFile, ref)
	}
	tok, err := createSession(ctx, b.handle, b.password)
	if err != nil {
		return "", fmt.Errorf("session: %w", err)
	}
	var out struct {
		Token string `json:"token"`
	}
	q := url.Values{"space": {string(ref)}}
	if err := xrpc(ctx, http.MethodGet, "com.atproto.space.getDelegationToken?"+q.Encode(), tok, nil, &out); err != nil {
		return "", fmt.Errorf("delegation: %w", err)
	}
	return out.Token, nil
}

func runSync(ctx context.Context, syncURL, secret, cursorFile string, rawRefs []string, grant, sessionFile string, accounts map[string]string) error {
	var refs []syntax.SpaceRef
	for _, raw := range rawRefs {
		ref, err := syntax.ParseSpaceRef(strings.TrimSpace(raw))
		if err != nil {
			return fmt.Errorf("parse space %q: %w", raw, err)
		}
		refs = append(refs, ref)
	}
	if grant != "s1a" && grant != "me" {
		return fmt.Errorf("unknown -grant %q", grant)
	}
	app, err := appclient.New(appclient.Config{
		SyncURL:      syncURL,
		BrokerSecret: secret,
		Backend: &backend{refs: refs, grant: grant, sessionFile: sessionFile,
			handle: accounts["S1A_HANDLE"], password: accounts["S1A_PASSWORD"]},
	})
	if err != nil {
		return fmt.Errorf("appclient: %w", err)
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if err := app.Run(ctx); err != nil && ctx.Err() == nil {
			log.Printf("control: %v", err)
		}
	}()
	go func() {
		defer wg.Done()
		// Hint once the control connection is up; reconciliation would find the
		// space within a minute anyway.
		for _, ref := range refs {
			ok := false
			for i := 0; i < 20 && ctx.Err() == nil && !ok; i++ {
				if err := app.NotifySpaceAvailable(ctx, ref); err == nil {
					ok = true
					log.Printf("control: space hint accepted for %s", ref)
				} else {
					time.Sleep(500 * time.Millisecond)
				}
			}
			if !ok {
				log.Printf("control: hint not accepted for %s; relying on reconciliation", ref)
			}
		}
	}()

	// Subscribe fails fatally (503) while the daemon is still recovering at
	// startup, so restart the consumer from its saved cursor until shutdown.
	for ctx.Err() == nil {
		if err := consume(ctx, syncURL, cursorFile); err != nil {
			log.Printf("consumer: %v; restarting in 3s", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(3 * time.Second):
		}
	}
	wg.Wait()
	return nil
}

func consume(ctx context.Context, syncURL, cursorFile string) error {
	var after uint64
	if raw, err := os.ReadFile(cursorFile); err == nil {
		after, _ = strconv.ParseUint(strings.TrimSpace(string(raw)), 10, 64)
	}
	log.Printf("consumer: starting after seq %d", after)
	client, err := jetstream.Subscribe(syncURL,
		jetstream.WithSpaces(),
		jetstream.WithSpaceTypes([]string{spaceType}),
		jetstream.WithAfterSeq(after),
	)
	if err != nil {
		return fmt.Errorf("subscribe: %w", err)
	}
	defer client.Close()

	for batch, err := range client.Events(ctx) {
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			if errors.Is(err, jetstream.ErrFatal) {
				return err
			}
			log.Printf("consumer: %v", err)
			continue
		}
		for _, ev := range batch.Events() {
			printEvent(ev)
		}
		if err := os.WriteFile(cursorFile, []byte(strconv.FormatUint(batch.LastCursor(), 10)), 0o644); err != nil {
			return fmt.Errorf("save cursor: %w", err)
		}
	}
	return nil
}

func printEvent(ev jetstream.Event) {
	switch {
	case ev.Commit != nil:
		text, _ := ev.Commit.Record["text"].(string)
		log.Printf("EVENT seq=%d %s %s %s/%s author=%s text=%q", ev.Seq, skey(ev.Space), ev.Commit.Operation, ev.Commit.Collection, ev.Commit.Rkey, ev.DID, text)
	case ev.Sync != nil:
		log.Printf("EVENT seq=%d sync author=%s space=%s", ev.Seq, ev.DID, ev.Space)
	case ev.Scope != nil:
		log.Printf("EVENT seq=%d scope %s cause=%s author=%s", ev.Seq, ev.Scope.Operation, ev.Scope.Cause, ev.DID)
	default:
		log.Printf("EVENT seq=%d kind=%v did=%s", ev.Seq, ev.Kind, ev.DID)
	}
}

// skey returns the last path segment of a space ref, for compact logs.
func skey(ref string) string {
	if i := strings.LastIndex(ref, "/"); i >= 0 {
		return ref[i+1:]
	}
	return ref
}

func write(ctx context.Context, space, handle, password, did, text string) (string, error) {
	tok, err := createSession(ctx, handle, password)
	if err != nil {
		return "", err
	}
	body := map[string]any{
		"space": space, "repo": did, "collection": collection,
		"record": map[string]any{
			"$type": collection, "text": text, "topic": "general",
			"createdAt": time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		},
	}
	var out struct {
		URI string `json:"uri"`
	}
	if err := xrpc(ctx, http.MethodPost, "com.atproto.space.createRecord", tok, body, &out); err != nil {
		return "", err
	}
	return out.URI, nil
}

func createSession(ctx context.Context, handle, password string) (string, error) {
	var out struct {
		AccessJwt string `json:"accessJwt"`
	}
	err := xrpc(ctx, http.MethodPost, "com.atproto.server.createSession", "", map[string]string{"identifier": handle, "password": password}, &out)
	return out.AccessJwt, err
}

func xrpc(ctx context.Context, method, path, token string, in, out any) error {
	var body *bytes.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	} else {
		body = bytes.NewReader(nil)
	}
	req, err := http.NewRequestWithContext(ctx, method, pdsURL+"/xrpc/"+path, body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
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
	return json.NewDecoder(resp.Body).Decode(out)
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
		k, v, ok := strings.Cut(strings.TrimSpace(sc.Text()), "=")
		if ok {
			out[k] = v
		}
	}
	if len(out) == 0 {
		return nil, errors.New("no entries")
	}
	return out, sc.Err()
}

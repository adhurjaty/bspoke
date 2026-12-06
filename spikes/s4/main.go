// Command s4 is throwaway spike code for M2 spike S4: what happens when a
// live Space's membership changes (late joins, removal, rejoining)?
//
//	s4 setup                  create the test space (owner s1a) with s1a as member
//	s4 member <add|readonly|remove> b
//	                          putMembers / removeMembers for s1b, as the owner
//	s4 removewriter b         com.atproto.space.removeWriter for s1b, as the owner
//	s4 list                   listMembers and listWriters, as the owner
//	s4 write <a|b> <text>     write a chat message as s1a or s1b
//	s4 records <a|b>          list that account's records in the space (its own repo)
//	s4 authorize b            s1b asks the owner's PDS for a space credential
//	                          (delegation token -> authorizeSpaceSync); shows
//	                          whether membership is checked and the expiry
//	s4 sync -grant <a|b>      consume the space through the sync service, with
//	                          the owner's (a) or the member's (b) grant
//
// The private sync listener (:3002) is only on the server's container network;
// reach it with an SSH tunnel (see ../s1/README.md). Passwords come from
// ~/.config/bspoke/test-accounts.env and are never printed.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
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

	"github.com/bluesky-social/indigo/atproto/atcrypto"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/appclient"
	"github.com/bluesky-social/jetstream-spaces/jetstream"
)

const (
	pdsURL     = "https://pds.bspoke.social"
	spaceType  = "social.bspoke.group"
	skeyName   = "s4-test"
	collection = "social.bspoke.chat.message"
)

var accounts map[string]string

func acct(who, field string) string { return accounts["S1"+strings.ToUpper(who)+"_"+field] }

func spaceRef() string {
	return fmt.Sprintf("at:space/%s/%s/%s", acct("a", "DID"), spaceType, skeyName)
}

func main() {
	log.SetFlags(log.Ltime | log.Lmicroseconds)
	home, _ := os.UserHomeDir()
	cfgDir := filepath.Join(home, ".config", "bspoke")
	fs := flag.NewFlagSet("s4", flag.ExitOnError)
	syncURL := fs.String("sync", "http://127.0.0.1:3002", "private jetstream-spaces root (via SSH tunnel)")
	grant := fs.String("grant", "a", "sync grant: a (owner) or b (member)")
	if len(os.Args) < 2 {
		log.Fatal("usage: see the package comment")
	}
	cmd := os.Args[1]
	_ = fs.Parse(os.Args[2:])
	var err error
	if accounts, err = loadEnv(filepath.Join(cfgDir, "test-accounts.env")); err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	args := fs.Args()
	space := spaceRef()

	switch cmd {
	case "setup":
		tok := session(ctx, "a")
		err := xrpc(ctx, "POST", "com.atproto.space.createSpace", tok, map[string]any{
			"spaceType": spaceType, "skey": skeyName,
			"policy": map[string]any{"$type": "com.atproto.memberspace.policy", "publicRead": false, "publicWrite": false},
		}, nil)
		if err != nil && !strings.Contains(err.Error(), "SpaceAlreadyExists") {
			log.Fatal(err)
		}
		must(putMembers(ctx, tok, space, acct("a", "DID"), true, true))
		log.Printf("space %s ready; s1a is a member", space)
	case "member":
		tok, did := session(ctx, "a"), acct("b", "DID")
		switch args[0] {
		case "add":
			must(putMembers(ctx, tok, space, did, true, true))
		case "readonly":
			must(putMembers(ctx, tok, space, did, true, false))
		case "remove":
			must(xrpc(ctx, "POST", "com.atproto.memberspace.removeMembers", tok, map[string]any{"space": space, "dids": []string{did}}, nil))
		default:
			log.Fatal("member add|readonly|remove b")
		}
		log.Printf("member %s s1b: ok", args[0])
	case "removewriter":
		must(xrpc(ctx, "POST", "com.atproto.space.removeWriter", session(ctx, "a"), map[string]any{"space": space, "repo": acct("b", "DID")}, nil))
		log.Print("removeWriter s1b: ok")
	case "list":
		tok, q := session(ctx, "a"), "space="+url.QueryEscape(space)
		var m struct{ Members []map[string]any }
		must(xrpc(ctx, "GET", "com.atproto.memberspace.listMembers?"+q, tok, nil, &m))
		log.Printf("members: %s", names(m.Members, "did"))
	case "write":
		who := args[0]
		var out struct{ URI string }
		err := xrpc(ctx, "POST", "com.atproto.space.createRecord", session(ctx, who), map[string]any{
			"space": space, "repo": acct(who, "DID"), "collection": collection,
			"record": map[string]any{"$type": collection, "text": args[1], "topic": "general", "createdAt": time.Now().UTC().Format("2006-01-02T15:04:05.000Z")},
		}, &out)
		if err != nil {
			log.Fatalf("write as s1%s REFUSED: %v", who, err)
		}
		log.Printf("write as s1%s OK: %s", who, out.URI)
	case "records":
		who := args[0]
		var out struct{ Records []map[string]any }
		q := url.Values{"space": {space}, "repo": {acct(who, "DID")}, "collection": {collection}}
		must(xrpc(ctx, "GET", "com.atproto.space.listRecords?"+q.Encode(), session(ctx, who), nil, &out))
		for _, r := range out.Records {
			v, _ := r["value"].(map[string]any)
			log.Printf("  %s %q", r["rkey"], v["text"])
		}
		log.Printf("s1%s has %d records in the space", who, len(out.Records))
	case "authorize":
		authorize(ctx, space)
	case "stale":
		stale(ctx, space, 60*time.Second, 12)
	case "sync":
		secret, err := os.ReadFile(filepath.Join(cfgDir, "broker-token"))
		must(err)
		if err := runSync(ctx, *syncURL, strings.TrimSpace(string(secret)), space, *grant); err != nil && ctx.Err() == nil {
			log.Fatal(err)
		}
	default:
		log.Fatalf("unknown command %q", cmd)
	}
}

// authorize does what a member's client or syncer does to read the space:
// a delegation token from the member's own PDS, exchanged at the space
// host for a space credential.
func authorize(ctx context.Context, space string) {
	var del struct{ Token string }
	if err := xrpc(ctx, "GET", "com.atproto.space.getDelegationToken?space="+url.QueryEscape(space), session(ctx, "b"), nil, &del); err != nil {
		log.Fatalf("delegation token: %v", err)
	}
	key, err := atcrypto.GeneratePrivateKeyP256()
	must(err)
	pub, err := key.PublicKey()
	must(err)
	var out struct {
		Credential string
		SpaceRev   string
	}
	err = xrpc(ctx, "POST", "com.atproto.space.authorizeSpaceSync", "", map[string]any{
		"space": space, "credentialKey": pub.DIDKey(), "delegationToken": del.Token,
	}, &out)
	if err != nil {
		log.Printf("authorize s1b: REFUSED: %v", err)
		return
	}
	var claims struct{ Iat, Exp int64 }
	if parts := strings.Split(out.Credential, "."); len(parts) == 3 {
		raw, _ := base64.RawURLEncoding.DecodeString(parts[1])
		_ = json.Unmarshal(raw, &claims)
	}
	log.Printf("authorize s1b: GRANTED a space credential valid %ds (until %s)", claims.Exp-claims.Iat, time.Unix(claims.Exp, 0).Format(time.TimeOnly))
}

// backend answers the sync service's authorization requests with one grant.
type backend struct {
	ref   syntax.SpaceRef
	grant string
}

func (b *backend) ListManagedSpaces(context.Context) ([]syntax.SpaceRef, error) {
	return []syntax.SpaceRef{b.ref}, nil
}

func (b *backend) Authorize(ctx context.Context, req appclient.AuthorizationRequest, respond func(appclient.Authorization) error) error {
	if req.Space != b.ref {
		return appclient.ErrSpaceNotManaged
	}
	grantID := "s4-" + b.grant
	for _, ex := range req.ExcludeGrantIDs {
		if ex == grantID {
			log.Printf("AUTHZ daemon excluded %s (the space host refused it); no other grant", grantID)
			return appclient.ErrNoEligibleGrant
		}
	}
	var del struct{ Token string }
	if err := xrpc(ctx, "GET", "com.atproto.space.getDelegationToken?space="+url.QueryEscape(string(b.ref)), session(ctx, b.grant), nil, &del); err != nil {
		log.Printf("AUTHZ delegation: %v", err)
		return appclient.ErrUnavailable
	}
	log.Printf("AUTHZ handing the daemon a fresh s1%s delegation", b.grant)
	return respond(appclient.Authorization{DelegationToken: del.Token, GrantID: grantID})
}

func runSync(ctx context.Context, syncURL, secret, space, grant string) error {
	ref, err := syntax.ParseSpaceRef(space)
	if err != nil {
		return err
	}
	app, err := appclient.New(appclient.Config{SyncURL: syncURL, BrokerSecret: secret, Backend: &backend{ref: ref, grant: grant}})
	if err != nil {
		return err
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		if err := app.Run(ctx); err != nil && ctx.Err() == nil {
			log.Printf("control: %v", err)
		}
	}()
	go func() {
		for i := 0; i < 20 && ctx.Err() == nil; i++ {
			if app.NotifySpaceAvailable(ctx, ref) == nil {
				log.Print("control: space hint accepted")
				return
			}
			time.Sleep(500 * time.Millisecond)
		}
	}()
	cursorFile := "s4-cursor-" + grant + ".txt"
	for ctx.Err() == nil {
		if err := consume(ctx, syncURL, cursorFile, space); err != nil {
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

func consume(ctx context.Context, syncURL, cursorFile, space string) error {
	var after uint64
	if raw, err := os.ReadFile(cursorFile); err == nil {
		after, _ = strconv.ParseUint(strings.TrimSpace(string(raw)), 10, 64)
	}
	log.Printf("consumer: starting after seq %d", after)
	client, err := jetstream.Subscribe(syncURL, jetstream.WithSpaces(), jetstream.WithSpaceTypes([]string{spaceType}), jetstream.WithAfterSeq(after))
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
			if ev.Space != space {
				continue // other spaces this sync service carries
			}
			who := map[string]string{acct("a", "DID"): "s1a", acct("b", "DID"): "s1b"}[ev.DID]
			switch {
			case ev.Commit != nil:
				text, _ := ev.Commit.Record["text"].(string)
				log.Printf("EVENT seq=%d %s %s/%s by %s %q", ev.Seq, ev.Commit.Operation, ev.Commit.Collection, ev.Commit.Rkey, who, text)
			case ev.Sync != nil:
				log.Printf("EVENT seq=%d sync (backfill marker) for %s", ev.Seq, who)
			case ev.Scope != nil:
				log.Printf("EVENT seq=%d scope %s cause=%s for %s", ev.Seq, ev.Scope.Operation, ev.Scope.Cause, who)
			default:
				log.Printf("EVENT seq=%d kind=%v for %s", ev.Seq, ev.Kind, who)
			}
		}
		if err := os.WriteFile(cursorFile, []byte(strconv.FormatUint(batch.LastCursor(), 10)), 0o644); err != nil {
			return err
		}
	}
	return nil
}

func putMembers(ctx context.Context, tok, space, did string, read, write bool) error {
	return xrpc(ctx, "POST", "com.atproto.memberspace.putMembers", tok, map[string]any{
		"space": space, "members": []map[string]any{{"did": did, "read": read, "write": write}},
	}, nil)
}

func names(items []map[string]any, key string) string {
	var out []string
	for _, it := range items {
		d, _ := it[key].(string)
		n := map[string]string{acct("a", "DID"): "s1a", acct("b", "DID"): "s1b"}[d]
		if n == "" {
			n = d
		}
		if r, ok := it["read"].(bool); ok {
			n += fmt.Sprintf("(read=%v write=%v)", r, it["write"])
		}
		out = append(out, n)
	}
	return "[" + strings.Join(out, ", ") + "]"
}

func session(ctx context.Context, who string) string {
	var out struct{ AccessJwt string }
	must(xrpc(ctx, "POST", "com.atproto.server.createSession", "", map[string]string{"identifier": acct(who, "HANDLE"), "password": acct(who, "PASSWORD")}, &out))
	return out.AccessJwt
}

func xrpc(ctx context.Context, method, path, token string, in, out any) error {
	var body bytes.Buffer
	if in != nil {
		if err := json.NewEncoder(&body).Encode(in); err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, pdsURL+"/xrpc/"+path, &body)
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
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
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

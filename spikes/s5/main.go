// Command s5 is throwaway spike code for M3 spike S5: the sync shape the
// indexer needs (edits and deletes, long runs across credential expiry, many
// spaces in one subscription, spaces added at runtime).
//
//	s5 setup <skey> <a|b>             create space <skey> owned by s1a or s1b and
//	                                  add it to s5-spaces.txt (picked up by sync)
//	s5 write <a|b> <skey> <text>      createRecord as s1a or s1b (password session)
//	s5 edit <a|b> <skey> <rkey> <text>   putRecord over an existing message
//	s5 delete <a|b> <skey> <rkey>     deleteRecord
//	s5 sync [-from 0]                 one subscription for every space in
//	                                  s5-spaces.txt, with a broker that answers
//	                                  Authorize with the space owner's delegation
//	s5 replay                         one-shot read from seq 0 (no broker), then exit
//	s5 heartbeat [-every 5m]          write a numbered message to every space on
//	                                  a timer, so gaps in the stream show up
//
// The private sync listener (:3002) is only on the server's container network;
// reach it with an SSH tunnel (see ../s4/README.md). Passwords come from
// ~/.config/bspoke/test-accounts.env and are never printed.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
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
	spaceType  = "social.bspoke.group"
	collection = "social.bspoke.chat.message"
	spacesFile = "s5-spaces.txt"
	cursorFile = "s5-cursor.txt"
)

var accounts map[string]string

func acct(who, field string) string { return accounts["S1"+strings.ToUpper(who)+"_"+field] }

func spaceOf(skey, owner string) string {
	return fmt.Sprintf("at:space/%s/%s/%s", acct(owner, "DID"), spaceType, skey)
}

func main() {
	log.SetFlags(log.Ltime | log.Lmicroseconds)
	home, _ := os.UserHomeDir()
	cfgDir := filepath.Join(home, ".config", "bspoke")
	fs := flag.NewFlagSet("s5", flag.ExitOnError)
	syncURL := fs.String("sync", "http://127.0.0.1:3002", "private jetstream-spaces root (via SSH tunnel)")
	from := fs.Int64("from", -1, "sync: start after this seq (default: saved cursor)")
	every := fs.Duration("every", 5*time.Minute, "heartbeat interval")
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

	switch cmd {
	case "setup":
		skey, owner := args[0], args[1]
		space := spaceOf(skey, owner)
		tok := session(ctx, owner)
		err := xrpc(ctx, "POST", "com.atproto.space.createSpace", tok, map[string]any{
			"spaceType": spaceType, "skey": skey,
			"policy": map[string]any{"$type": "com.atproto.memberspace.policy", "publicRead": false, "publicWrite": false},
		}, nil)
		if err != nil && !strings.Contains(err.Error(), "SpaceAlreadyExists") {
			log.Fatal(err)
		}
		must(putMembers(ctx, tok, space, acct(owner, "DID"), true, true))
		spaces := readSpaces()
		if _, ok := spaces[space]; !ok {
			f, err := os.OpenFile(spacesFile, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
			must(err)
			fmt.Fprintf(f, "%s %s\n", skey, owner)
			must(f.Close())
		}
		log.Printf("space %s ready (owner s1%s)", space, owner)
	case "write":
		who, skey := args[0], args[1]
		uri := write(ctx, who, findSpace(skey), args[2])
		log.Printf("write as s1%s OK: %s", who, uri)
	case "edit":
		who, skey, rkey := args[0], args[1], args[2]
		err := xrpc(ctx, "POST", "com.atproto.space.putRecord", session(ctx, who), map[string]any{
			"space": findSpace(skey), "repo": acct(who, "DID"), "collection": collection, "rkey": rkey,
			"record": map[string]any{"$type": collection, "text": args[3], "topic": "general", "createdAt": now()},
		}, nil)
		if err != nil {
			log.Fatalf("edit as s1%s REFUSED: %v", who, err)
		}
		log.Printf("edit as s1%s OK: %s", who, rkey)
	case "delete":
		who, skey, rkey := args[0], args[1], args[2]
		err := xrpc(ctx, "POST", "com.atproto.space.deleteRecord", session(ctx, who), map[string]any{
			"space": findSpace(skey), "repo": acct(who, "DID"), "collection": collection, "rkey": rkey,
		}, nil)
		if err != nil {
			log.Fatalf("delete as s1%s REFUSED: %v", who, err)
		}
		log.Printf("delete as s1%s OK: %s", who, rkey)
	case "replay":
		replay(ctx, *syncURL)
	case "heartbeat":
		heartbeat(ctx, *every)
	case "sync":
		secret, err := os.ReadFile(filepath.Join(cfgDir, "broker-token"))
		must(err)
		if err := runSync(ctx, *syncURL, strings.TrimSpace(string(secret)), *from); err != nil && ctx.Err() == nil {
			log.Fatal(err)
		}
	default:
		log.Fatalf("unknown command %q", cmd)
	}
}

func now() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func write(ctx context.Context, who, space, text string) string {
	var out struct{ URI string }
	err := xrpc(ctx, "POST", "com.atproto.space.createRecord", session(ctx, who), map[string]any{
		"space": space, "repo": acct(who, "DID"), "collection": collection,
		"record": map[string]any{"$type": collection, "text": text, "topic": "general", "createdAt": now()},
	}, &out)
	if err != nil {
		log.Fatalf("write as s1%s REFUSED: %v", who, err)
	}
	return out.URI
}

// readSpaces returns space ref -> owner ("a" or "b") from s5-spaces.txt.
func readSpaces() map[string]string {
	out := map[string]string{}
	raw, err := os.ReadFile(spacesFile)
	if err != nil {
		return out
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if skey, owner, ok := strings.Cut(strings.TrimSpace(line), " "); ok {
			out[spaceOf(skey, owner)] = owner
		}
	}
	return out
}

func findSpace(skey string) string {
	for space := range readSpaces() {
		if strings.HasSuffix(space, "/"+skey) {
			return space
		}
	}
	log.Fatalf("space %s isn't in %s (run setup)", skey, spacesFile)
	return ""
}

func short(space string) string { return space[strings.LastIndex(space, "/")+1:] }

func heartbeat(ctx context.Context, every time.Duration) {
	for n := 1; ctx.Err() == nil; n++ {
		spaces := readSpaces()
		keys := make([]string, 0, len(spaces))
		for s := range spaces {
			keys = append(keys, s)
		}
		sort.Strings(keys)
		for _, space := range keys {
			owner := spaces[space]
			uri := write(ctx, owner, space, fmt.Sprintf("hb %d", n))
			log.Printf("HB sent %s #%d %s", short(space), n, uri[strings.LastIndex(uri, "/")+1:])
		}
		select {
		case <-ctx.Done():
		case <-time.After(every):
		}
	}
}

// broker answers the sync service with the owner's delegation for each space
// in s5-spaces.txt, the way T1's backend would for every group account.
type broker struct{}

func (broker) ListManagedSpaces(context.Context) ([]syntax.SpaceRef, error) {
	var out []syntax.SpaceRef
	for space := range readSpaces() {
		ref, err := syntax.ParseSpaceRef(space)
		if err != nil {
			return nil, err
		}
		out = append(out, ref)
	}
	log.Printf("LIST managed spaces: %d", len(out))
	return out, nil
}

func (broker) Authorize(ctx context.Context, req appclient.AuthorizationRequest, respond func(appclient.Authorization) error) error {
	owner, ok := readSpaces()[req.Space.String()]
	if !ok {
		log.Printf("AUTHZ %s: not managed", req.Space)
		return appclient.ErrSpaceNotManaged
	}
	grantID := "s5-owner-" + owner
	for _, ex := range req.ExcludeGrantIDs {
		if ex == grantID {
			log.Printf("AUTHZ %s: daemon excluded %s", short(req.Space.String()), grantID)
			return appclient.ErrNoEligibleGrant
		}
	}
	var del struct{ Token string }
	if err := xrpc(ctx, "GET", "com.atproto.space.getDelegationToken?space="+url.QueryEscape(req.Space.String()), session(ctx, owner), nil, &del); err != nil {
		log.Printf("AUTHZ %s: delegation: %v", short(req.Space.String()), err)
		return appclient.ErrUnavailable
	}
	log.Printf("AUTHZ %s: fresh s1%s delegation", short(req.Space.String()), owner)
	return respond(appclient.Authorization{DelegationToken: del.Token, GrantID: grantID})
}

func runSync(ctx context.Context, syncURL, secret string, from int64) error {
	app, err := appclient.New(appclient.Config{SyncURL: syncURL, BrokerSecret: secret, Backend: broker{}})
	if err != nil {
		return err
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if err := app.Run(ctx); err != nil && ctx.Err() == nil {
			log.Printf("control: %v", err)
		}
	}()
	// Announce spaces as they appear in the file (T1 would do this right
	// after createGroup).
	go func() {
		defer wg.Done()
		announced := map[string]bool{}
		for ctx.Err() == nil {
			for space := range readSpaces() {
				if announced[space] || strings.Contains(space, "quiet") {
					continue // "quiet" spaces test discovery without a hint
				}
				ref, _ := syntax.ParseSpaceRef(space)
				if err := app.NotifySpaceAvailable(ctx, ref); err != nil {
					log.Printf("NOTIFY %s: %v (will retry)", short(space), err)
					continue
				}
				announced[space] = true
				log.Printf("NOTIFY %s: hint accepted", short(space))
			}
			select {
			case <-ctx.Done():
			case <-time.After(5 * time.Second):
			}
		}
	}()
	if from >= 0 {
		must(os.WriteFile(cursorFile, []byte(strconv.FormatInt(from, 10)), 0o644))
	}
	for ctx.Err() == nil {
		if err := consume(ctx, syncURL); err != nil {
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

func consume(ctx context.Context, syncURL string) error {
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
		spaces := readSpaces()
		for _, ev := range batch.Events() {
			if _, ok := spaces[ev.Space]; !ok {
				continue // other spaces this sync service carries
			}
			who := map[string]string{acct("a", "DID"): "s1a", acct("b", "DID"): "s1b"}[ev.DID]
			lag := time.Since(time.UnixMicro(ev.TimeUS)).Round(time.Millisecond)
			switch {
			case ev.Commit != nil:
				text, _ := ev.Commit.Record["text"].(string)
				log.Printf("EVENT %s seq=%d %s %s by %s cid=%q record=%v text=%q lag=%s",
					short(ev.Space), ev.Seq, ev.Commit.Operation, ev.Commit.Rkey, who, ev.Commit.CID, ev.Commit.Record != nil, text, lag)
			case ev.Sync != nil:
				log.Printf("EVENT %s seq=%d sync (backfill marker) for %s", short(ev.Space), ev.Seq, who)
			case ev.Scope != nil:
				log.Printf("EVENT %s seq=%d scope %s cause=%s for %s", short(ev.Space), ev.Seq, ev.Scope.Operation, ev.Scope.Cause, who)
			default:
				log.Printf("EVENT %s seq=%d kind=%v for %s", short(ev.Space), ev.Seq, ev.Kind, who)
			}
		}
		if err := os.WriteFile(cursorFile, []byte(strconv.FormatUint(batch.LastCursor(), 10)), 0o644); err != nil {
			return err
		}
	}
	return nil
}

// replay reads the stream from seq 0 without a broker and prints our spaces'
// events, stopping after 5 seconds without events.
func replay(ctx context.Context, syncURL string) {
	client, err := jetstream.Subscribe(syncURL, jetstream.WithSpaces(), jetstream.WithSpaceTypes([]string{spaceType}), jetstream.WithAfterSeq(0))
	must(err)
	defer client.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	idle := time.AfterFunc(5*time.Second, cancel)
	spaces := readSpaces()
	for batch, err := range client.Events(ctx) {
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("replay: %v", err)
			continue
		}
		idle.Reset(5 * time.Second)
		for _, ev := range batch.Events() {
			if _, ok := spaces[ev.Space]; !ok || ev.Commit == nil {
				continue
			}
			text, _ := ev.Commit.Record["text"].(string)
			log.Printf("REPLAY %s seq=%d %s %s %q", short(ev.Space), ev.Seq, ev.Commit.Operation, ev.Commit.Rkey, text)
		}
	}
}

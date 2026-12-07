// Command probe is throwaway code for M5 spike S1 case 4: can the backend read
// a space's source of truth (who writes in it, and their records) with a
// space credential, and how long does it take?
//
//	GOWORK=off go run . <space> <member-handle> <password>
//
// It gets a delegation token as the member (the production reconciler would
// use the group account's, as the indexer's broker does), exchanges it for a
// space credential, lists the writers, then every writer's ops from the start.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/bluesky-social/indigo/atproto/atclient"
	"github.com/bluesky-social/indigo/atproto/atcrypto"
	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/spaces"
)

func main() {
	if len(os.Args) != 4 {
		log.Fatal("usage: probe <space> <member-handle> <password>")
	}
	ctx := context.Background()
	ref, err := syntax.ParseSpaceRef(os.Args[1])
	must(err)

	pds := atclient.NewAPIClient("http://localhost:2583")
	var sess struct{ AccessJwt string }
	must(pds.Post(ctx, "com.atproto.server.createSession", map[string]string{"identifier": os.Args[2], "password": os.Args[3]}, &sess))
	pds.Headers = http.Header{"Authorization": []string{"Bearer " + sess.AccessJwt}}

	start := time.Now()
	deleg, err := spaces.GetDelegationToken(ctx, pds, ref)
	must(err)
	dir := &identity.BaseDirectory{PLCURL: "http://localhost:2582", SkipHandleVerification: true}
	client := spaces.NewClient(spaces.ClientOptions{Directory: dir})
	key, err := atcrypto.GeneratePrivateKeyP256()
	must(err)
	cred, err := client.ExchangeCredential(ctx, ref, deleg, key, spaces.CredentialExchangeOptions{})
	must(err)
	fmt.Printf("credential: %v (space rev %v)\n", time.Since(start).Round(time.Millisecond), cred.SpaceRevision())

	space := client.Space(ref, cred)
	t := time.Now()
	var writers []spaces.WriterInfo
	var cursor *string
	for {
		page, err := space.ListWriters(ctx, spaces.ListWritersOptions{Cursor: cursor})
		must(err)
		writers = append(writers, page.Repos...)
		if cursor = page.Cursor; cursor == nil {
			break
		}
	}
	fmt.Printf("listWriters: %d writers in %v\n", len(writers), time.Since(t).Round(time.Millisecond))

	for _, w := range writers {
		t := time.Now()
		live := map[string]bool{}
		ops, pages := 0, 0
		var cursor *string
		for {
			page, err := space.Repo(w.Author).ListOps(ctx, spaces.ListOpsOptions{Cursor: cursor})
			must(err)
			pages++
			for _, op := range page.Ops {
				ops++
				if op.Collection != "social.bspoke.chat.message" {
					continue
				}
				live[op.Rkey.String()] = op.CID != nil
			}
			if cursor = page.Cursor; cursor == nil {
				break
			}
		}
		n := 0
		for _, ok := range live {
			if ok {
				n++
			}
		}
		fmt.Printf("  %s rev %s removed=%v: %d ops in %d pages, %d live messages, %v\n",
			w.Author, w.RepoRev, w.Removed, ops, pages, n, time.Since(t).Round(time.Millisecond))
	}

	// Incremental: ops since the newest writer's revision should be empty.
	if len(writers) > 0 {
		last := writers[len(writers)-1]
		t := time.Now()
		page, err := space.Repo(last.Author).ListOps(ctx, spaces.ListOpsOptions{Since: &last.RepoRev})
		must(err)
		b, _ := json.Marshal(len(page.Ops))
		fmt.Printf("ops since %s's latest rev: %s in %v\n", last.Author, b, time.Since(t).Round(time.Millisecond))
	}
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

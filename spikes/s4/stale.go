package main

import (
	"context"
	"log"
	"net/url"
	"time"

	"github.com/bluesky-social/indigo/atproto/atcrypto"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/spaces"
)

// stale: s1b (a member) gets a space credential and reads s1a's repo in the
// space; the owner removes s1b; s1b keeps reading with the same credential.
// Re-adds s1b at the end so the space is left as it was.
func stale(ctx context.Context, space string, every time.Duration, rounds int) {
	ref, err := syntax.ParseSpaceRef(space)
	must(err)
	var del struct{ Token string }
	must(xrpc(ctx, "GET", "com.atproto.space.getDelegationToken?space="+url.QueryEscape(space), session(ctx, "b"), nil, &del))
	key, err := atcrypto.GeneratePrivateKeyP256()
	must(err)
	client := spaces.NewClient(spaces.ClientOptions{})
	cred, err := client.ExchangeCredential(ctx, ref, del.Token, key, spaces.CredentialExchangeOptions{})
	must(err)
	sp := client.Space(ref, cred)
	read := func(label string) {
		page, err := sp.ListWriters(ctx, spaces.ListWritersOptions{})
		if err != nil {
			log.Printf("READ %s: REFUSED: %v", label, err)
			return
		}
		ops, err := sp.Repo(syntax.DID(acct("a", "DID"))).ListOps(ctx, spaces.ListOpsOptions{})
		if err != nil {
			log.Printf("READ %s: writers=%d, ops REFUSED: %v", label, len(page.Repos), err)
			return
		}
		log.Printf("READ %s: OK (writers=%d, s1a ops=%d)", label, len(page.Repos), len(ops.Ops))
	}
	read("as member")
	must(xrpc(ctx, "POST", "com.atproto.memberspace.removeMembers", session(ctx, "a"), map[string]any{"space": space, "dids": []string{acct("b", "DID")}}, nil))
	removed := time.Now()
	log.Print("owner removed s1b")
	for i := 0; i < rounds; i++ {
		read("after removal +" + time.Since(removed).Round(time.Second).String())
		time.Sleep(every)
	}
	must(putMembers(ctx, session(ctx, "a"), space, acct("b", "DID"), true, true))
	log.Print("re-added s1b")
}

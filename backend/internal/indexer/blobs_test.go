package indexer

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/spaces"
)

func TestTokenExpiry(t *testing.T) {
	payload := base64.RawURLEncoding.EncodeToString([]byte(`{"iss":"x","exp":1798387200}`))
	exp, err := tokenExpiry("header." + payload + ".sig")
	if err != nil || !exp.Equal(time.Unix(1798387200, 0)) {
		t.Fatalf("exp = %v, %v", exp, err)
	}
	for _, bad := range []string{"", "a.b", "a.!!!.c", "a." + base64.RawURLEncoding.EncodeToString([]byte(`{}`)) + ".c"} {
		if _, err := tokenExpiry(bad); err == nil {
			t.Errorf("tokenExpiry(%q) succeeded", bad)
		}
	}
}

// The credential is reused until a minute before it expires, then renewed;
// fresh forces a new one; each space has its own.
func TestSpaceCredentialCache(t *testing.T) {
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	ix := &Indexer{spaceCreds: map[string]cachedSpace{}, now: func() time.Time { return now }}
	client := spaces.NewClient(spaces.ClientOptions{})
	exchanges := map[string]int{}
	ix.exchange = func(_ context.Context, sp string) (*spaces.Space, time.Time, error) {
		exchanges[sp]++
		if sp == "fail" {
			return nil, time.Time{}, errors.New("delegation refused")
		}
		ref, err := syntax.ParseSpaceRef(sp)
		if err != nil {
			return nil, time.Time{}, err
		}
		return client.Space(ref, nil), now.Add(10 * time.Minute), nil
	}
	ctx := context.Background()
	a := "at:space/did:plc:group0000000000000000000/social.bspoke.group/a"
	b := "at:space/did:plc:group0000000000000000000/social.bspoke.group/b"
	use := func(sp string, fresh bool) {
		t.Helper()
		if _, err := ix.space(ctx, sp, fresh); err != nil {
			t.Fatal(err)
		}
	}
	use(a, false)
	use(a, false)
	now = now.Add(8*time.Minute + 59*time.Second) // 61 s left: still reused
	use(a, false)
	if exchanges[a] != 1 {
		t.Fatalf("%d exchanges within the credential's life, want 1", exchanges[a])
	}
	now = now.Add(2 * time.Second) // 59 s left: renewed
	use(a, false)
	use(a, true) // forced
	use(b, false)
	if exchanges[a] != 3 || exchanges[b] != 1 {
		t.Fatalf("exchanges = %v, want a: 3, b: 1", exchanges)
	}
	if _, err := ix.space(ctx, "fail", false); err == nil || fmt.Sprint(err) != "delegation refused" {
		t.Fatalf("failing exchange: %v", err)
	}
	if _, ok := ix.spaceCreds["fail"]; ok {
		t.Fatal("a failed exchange was cached")
	}
}

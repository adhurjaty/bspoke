package chat

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// summary renders a message's reactions as "🎉 2 [alice:r1 bob:r2], ...".
func summary(m *bspoke.ChatDefs_MessageView) string {
	out := ""
	for i, r := range m.Reactions {
		if i > 0 {
			out += ", "
		}
		out += fmt.Sprintf("%s %d [", r.Emoji, r.Count)
		for j, p := range r.Reactors {
			if j > 0 {
				out += " "
			}
			out += map[string]string{alice.String(): "alice", bob.String(): "bob"}[p.Did] + ":" + p.Rkey
		}
		out += "]"
	}
	return out
}

func TestReactionsInViews(t *testing.T) {
	ctx := context.Background()
	s, want := fixture(t)
	newest := want[0] // m8, alice's
	other := want[1]  // m6, bob's
	deleted := fmt.Sprintf("%s/%s/social.bspoke.chat.message/m7", space, bob)
	at := time.Date(2026, 12, 1, 13, 0, 0, 0, time.UTC)
	for i, r := range []struct{ reactor, rkey, subject, emoji string }{
		{bob.String(), "r1", newest, "🎉"},
		{alice.String(), "r2", newest, "👍"},
		{alice.String(), "r3", newest, "🎉"},
		{alice.String(), "r4", newest, "🎉"}, // alice's second 🎉 (another phone): listed, counted once
		{alice.String(), "r5", other, "😂"},
		{alice.String(), "r6", deleted, "🎉"}, // on a deleted message: never shown
		{bob.String(), "r7", newest, "👀"},    // taken back
	} {
		var gone *time.Time
		if r.rkey == "r7" {
			gone = &at
		}
		if _, err := s.DB.Exec(ctx, `
			INSERT INTO reactions (uri, space, reactor_did, rkey, subject_uri, emoji, created_at, sent_at, deleted_at, seq)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9)`,
			space+"/"+r.reactor+"/social.bspoke.chat.reaction/"+r.rkey, space, r.reactor, r.rkey, r.subject, r.emoji,
			at.Add(time.Duration(i)*time.Second), gone, 100+i); err != nil {
			t.Fatal(err)
		}
	}
	wantNewest := "🎉 2 [bob:r1 alice:r3 alice:r4], 👍 1 [alice:r2]"

	msgs, _, err := s.Messages(ctx, alice, Query{Space: space})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, m := range msgs {
		got[m.Uri] = summary(m)
	}
	if got[newest] != wantNewest || got[other] != "😂 1 [alice:r5]" {
		t.Fatalf("getMessages reactions: newest %q, other %q", got[newest], got[other])
	}
	for uri, sum := range got {
		if uri != newest && uri != other && sum != "" {
			t.Fatalf("%s has reactions %q, want none", uri, sum)
		}
	}

	// The live update's view (one for every member).
	v, err := s.View(ctx, newest)
	if err != nil {
		t.Fatal(err)
	}
	if summary(v) != wantNewest {
		t.Fatalf("View reactions = %q, want %q", summary(v), wantNewest)
	}

	// The home feed.
	items, err := s.hydrate(ctx, alice, []string{newest, other})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || summary(items[0].Message) != wantNewest || summary(items[1].Message) != "😂 1 [alice:r5]" {
		t.Fatalf("home feed items = %d, reactions %q", len(items), summary(items[0].Message))
	}
}

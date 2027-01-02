package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
	"github.com/adhurjaty/bspoke/backend/internal/profiles"
)

const (
	space = "at:space/did:plc:group0000000000000000000/social.bspoke.group/main"
	alice = syntax.DID("did:plc:alice0000000000000000000")
	bob   = syntax.DID("did:plc:bob000000000000000000000") // removed
	carol = syntax.DID("did:plc:carol0000000000000000000") // never a member
)

type fakeHandles map[string]string

func (f fakeHandles) Handle(_ context.Context, did syntax.DID) string { return f[did.String()] }

// fixture: alice's group, bob removed; 9 messages, 1 of them deleted, two
// sharing a sent time (the URI breaks the tie). Returns the expected order
// of the visible ones (newest first) for all topics.
func fixture(t *testing.T) (*Service, []string) {
	t.Helper()
	pool := dbtest.Open(t)
	ctx := context.Background()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status)
	      VALUES ('g1', $1, 'key-00001', 'G', 'did:plc:group0000000000000000000', $2, 'ready')`, alice, space)
	exec(`INSERT INTO group_members (group_id, did, joined_at) VALUES ('g1', $1, '2026-12-01')`, alice)
	exec(`INSERT INTO group_members (group_id, did, joined_at, left_at) VALUES ('g1', $1, '2026-12-01', '2026-12-02')`, bob)
	base := time.Date(2026, 12, 1, 12, 0, 0, 123456000, time.UTC) // sub-ms precision on purpose
	var want []string
	for i := range 9 {
		author, topic := alice, "general"
		if i%3 == 0 {
			author = bob
		}
		if i%2 == 1 {
			topic = "plans"
		}
		sent := base.Add(time.Duration(i) * time.Minute)
		if i == 5 {
			sent = base.Add(4 * time.Minute) // same as i == 4
		}
		uri := fmt.Sprintf("%s/%s/social.bspoke.chat.message/m%d", space, author, i)
		var deleted *time.Time
		if i == 7 {
			deleted = &sent
		}
		exec(`INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, deleted_at, seq)
		      VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9)`, uri, space, author, fmt.Sprintf("m%d", i), topic, fmt.Sprintf("text %d", i), sent, deleted, i+1)
		if deleted == nil {
			want = append([]string{uri}, want...)
		}
	}
	// m4 and m5 share a sent time: m5's URI sorts higher, so it comes first.
	return &Service{DB: pool, Handles: fakeHandles{alice.String(): "alice.test"}}, want
}

func TestPagingReturnsEveryMessageOnceInOrder(t *testing.T) {
	ctx := context.Background()
	s, want := fixture(t)
	var got []string
	cursor, pages := "", 0
	for {
		msgs, next, err := s.Messages(ctx, alice, Query{Space: space, Limit: 3, Cursor: cursor})
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range msgs {
			got = append(got, m.Uri)
		}
		pages++
		if next == "" {
			break
		}
		cursor = next
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("paged = %v\nwant    %v", got, want)
	}
	if pages != 3 {
		t.Fatalf("%d pages, want 3 (8 messages, 3 per page)", pages)
	}
}

func TestTopicAndAuthors(t *testing.T) {
	ctx := context.Background()
	s, _ := fixture(t)
	msgs, next, err := s.Messages(ctx, alice, Query{Space: space, Topic: "plans"})
	if err != nil {
		t.Fatal(err)
	}
	if next != "" || len(msgs) != 3 { // m1, m3, m5 (m7 deleted)
		t.Fatalf("plans: %d messages, cursor %q", len(msgs), next)
	}
	for _, m := range msgs {
		if m.Topic != "plans" {
			t.Fatalf("topic %q in plans", m.Topic)
		}
		switch m.Author.Did {
		case alice.String():
			if !m.Author.IsMember || m.Author.Handle == nil || *m.Author.Handle != "alice.test" {
				t.Fatalf("alice = %+v", m.Author)
			}
		case bob.String():
			if m.Author.IsMember || m.Author.Handle != nil {
				t.Fatalf("removed bob = %+v; want isMember false (shown as removed)", m.Author)
			}
		}
	}
}

func TestAccessAndValidation(t *testing.T) {
	ctx := context.Background()
	s, _ := fixture(t)
	for _, who := range []syntax.DID{bob, carol} {
		if _, _, err := s.Messages(ctx, who, Query{Space: space}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("%s: err = %v, want ErrGroupNotFound", who, err)
		}
	}
	if _, _, err := s.Messages(ctx, alice, Query{Space: space + "x"}); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("unknown space: err = %v", err)
	}
	for _, q := range []Query{
		{Space: space, Limit: 101},
		{Space: space, Limit: -1},
		{Space: space, Topic: "a b"},
		{Space: space, Cursor: "!!"},
		{Space: space, Cursor: "bm9zcGFjZQ"}, // "nospace"
	} {
		if _, _, err := s.Messages(ctx, alice, q); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%+v: err = %v, want ErrInvalid", q, err)
		}
	}
}

// A message's images come back in getMessages and the live view, without
// the stored sizes.
func TestImages(t *testing.T) {
	ctx := context.Background()
	s, want := fixture(t)
	const gif = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy"
	if _, err := s.DB.Exec(ctx, `UPDATE messages SET images = $2 WHERE uri = $1`, want[0],
		`[{"cid":"`+gif+`","mimeType":"image/gif","alt":"a party","aspectRatio":{"width":220,"height":124},"size":516111},
		  {"cid":"`+gif+`","mimeType":"image/jpeg","size":10}]`); err != nil {
		t.Fatal(err)
	}
	msgs, _, err := s.Messages(ctx, alice, Query{Space: space})
	if err != nil {
		t.Fatal(err)
	}
	m := msgs[0]
	if m.Uri != want[0] || len(m.Images) != 2 || m.Images[0].Cid != gif || m.Images[0].MimeType != "image/gif" ||
		*m.Images[0].Alt != "a party" || m.Images[0].AspectRatio.Width != 220 || m.Images[1].Alt != nil || m.Images[1].AspectRatio != nil {
		t.Fatalf("first message = %+v", m)
	}
	if len(msgs[1].Images) != 0 {
		t.Fatalf("a message without images has %+v", msgs[1].Images)
	}
	v, err := s.View(ctx, want[0])
	if err != nil || v == nil || len(v.Images) != 2 {
		t.Fatalf("View = %+v, %v", v, err)
	}
}

func TestRecordAsWritten(t *testing.T) {
	ctx := context.Background()
	s, want := fixture(t)
	const rec = `{"$type": "social.bspoke.chat.message", "text": "text 8", "facets": [{"index": {"byteEnd": 4, "byteStart": 0}}]}`
	if _, err := s.DB.Exec(ctx, `UPDATE messages SET record = $2 WHERE uri = $1`, want[0], rec); err != nil {
		t.Fatal(err)
	}
	msgs, _, err := s.Messages(ctx, alice, Query{Space: space})
	if err != nil {
		t.Fatal(err)
	}
	var got, wantRec any
	_ = json.Unmarshal([]byte(rec), &wantRec)
	if msgs[0].Record == nil || json.Unmarshal(msgs[0].Record.JSON, &got) != nil || !reflect.DeepEqual(got, wantRec) {
		t.Fatalf("first message's record = %v", msgs[0].Record)
	}
	if msgs[1].Record != nil {
		t.Fatalf("a message stored without a record has one: %s", msgs[1].Record.JSON)
	}
	if v, err := s.View(ctx, want[0]); err != nil || v == nil || v.Record == nil {
		t.Fatalf("View (live events) = %+v, %v; want the record", v, err)
	}
}

func TestAuthorsHaveAliases(t *testing.T) {
	ctx := context.Background()
	s, want := fixture(t)
	s.Profiles = &profiles.Service{DB: s.DB}
	if _, err := s.Profiles.Put(ctx, alice.String(), "Alice B"); err != nil {
		t.Fatal(err)
	}
	got, _, err := s.Messages(ctx, alice, Query{Space: space, Limit: 50})
	if err != nil || len(got) != len(want) {
		t.Fatalf("got %d messages, %v", len(got), err)
	}
	for _, m := range got {
		switch m.Author.Did {
		case alice.String():
			if m.Author.DisplayName == nil || *m.Author.DisplayName != "Alice B" || m.Author.Handle == nil {
				t.Fatalf("alice's author view = %+v; want her alias and handle", m.Author)
			}
		default:
			if m.Author.DisplayName != nil {
				t.Fatalf("bob's author view has alias %q", *m.Author.DisplayName)
			}
		}
	}
	v, err := s.View(ctx, want[len(want)-1])
	if err != nil || v == nil {
		t.Fatal(err)
	}
	if v.Author.Did == alice.String() && (v.Author.DisplayName == nil || *v.Author.DisplayName != "Alice B") {
		t.Fatalf("View author = %+v", v.Author)
	}
}

package chat

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
)

const (
	subSpace    = "at:space/did:plc:group0000000000000000000/social.bspoke.group/sub"
	secretSpace = "at:space/did:plc:group0000000000000000000/social.bspoke.group/secret"
	leftSpace   = "at:space/did:plc:other0000000000000000000/social.bspoke.group/main"
)

// homeFixture adds to fixture's group: a subgroup alice is in, a subgroup
// she isn't in, and a group she left, each with messages interleaved in time
// with the main group's. Returns the expected home feed, newest first.
func homeFixture(t *testing.T) (*Service, []string) {
	t.Helper()
	s, mainWant := fixture(t)
	ctx := context.Background()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := s.DB.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status, parent_id) VALUES
	      ('g2', $1, 'key-00002', 'Sub', 'did:plc:group0000000000000000000', $2, 'ready', 'g1'),
	      ('g3', $3, 'key-00003', 'Secret', 'did:plc:group0000000000000000000', $4, 'ready', 'g1'),
	      ('g4', $1, 'key-00004', 'Left', 'did:plc:other0000000000000000000', $5, 'ready', NULL)`,
		alice, subSpace, carol, secretSpace, leftSpace)
	exec(`INSERT INTO group_members (group_id, did, joined_at, left_at) VALUES
	      ('g2', $1, '2026-12-01', NULL), ('g3', $2, '2026-12-01', NULL), ('g4', $1, '2026-12-01', '2026-12-02')`, alice, carol)
	base := time.Date(2026, 12, 1, 12, 0, 30, 0, time.UTC) // between the main group's minutes
	extra := map[string][]string{}
	for i, sp := range []string{subSpace, secretSpace, leftSpace, subSpace} {
		author := alice
		if sp == secretSpace {
			author = carol
		}
		uri := fmt.Sprintf("%s/%s/social.bspoke.chat.message/x%d", sp, author, i)
		exec(`INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, seq)
		      VALUES ($1, $2, $3, $4, 'general', 'x', $5, $5, $6)`, uri, sp, author, fmt.Sprintf("x%d", i), base.Add(time.Duration(i*2)*time.Minute), 100+i)
		extra[sp] = append(extra[sp], uri)
	}
	// Visible: the main group's, plus the subgroup's x0 (12:00:30) and x3 (12:06:30).
	want := slices.Clone(mainWant)
	insertBySent := func(uri string, sent time.Time) {
		for i, u := range want {
			var at time.Time
			if err := s.DB.QueryRow(ctx, `SELECT sent_at FROM messages WHERE uri = $1`, u).Scan(&at); err != nil {
				t.Fatal(err)
			}
			if sent.After(at) {
				want = slices.Insert(want, i, uri)
				return
			}
		}
		want = append(want, uri)
	}
	insertBySent(extra[subSpace][0], base)
	insertBySent(extra[subSpace][1], base.Add(6*time.Minute))
	return s, want
}

func TestHomePagesAcrossGroupsAndSubgroups(t *testing.T) {
	ctx := context.Background()
	s, want := homeFixture(t)
	var got []string
	cursor := ""
	for range 20 {
		items, next, err := s.Feed(ctx, HomeSkeleton{s}, alice, cursor, 4)
		if err != nil {
			t.Fatal(err)
		}
		for _, it := range items {
			got = append(got, it.Message.Uri)
			switch it.Group.Space {
			case space:
				if it.Group.Name != "G" || it.Group.Parent != nil {
					t.Errorf("main group ref = %+v", it.Group)
				}
			case subSpace:
				if it.Group.Name != "Sub" || it.Group.Parent == nil || it.Group.Parent.Space != space || it.Group.Parent.Name != "G" {
					t.Errorf("subgroup ref = %+v", it.Group)
				}
			default:
				t.Errorf("message from %s in alice's feed", it.Group.Space)
			}
		}
		if next == "" {
			break
		}
		cursor = next
	}
	if !slices.Equal(got, want) {
		t.Fatalf("feed =\n%v\nwant\n%v", got, want)
	}
}

// fixedSkeleton stands in for an untrusted custom feed.
type fixedSkeleton []string

func (f fixedSkeleton) Skeleton(context.Context, syntax.DID, string, int) ([]string, string, error) {
	return f, "", nil
}

func TestHydrationDropsWhatTheViewerCantRead(t *testing.T) {
	ctx := context.Background()
	s, want := homeFixture(t)
	secret := secretSpace + "/" + carol.String() + "/social.bspoke.chat.message/x1"
	left := leftSpace + "/" + alice.String() + "/social.bspoke.chat.message/x2"
	deleted := space + "/" + alice.String() + "/social.bspoke.chat.message/m7"
	sk := fixedSkeleton{want[1], secret, left, deleted, "at:space/nope", want[0]}
	items, _, err := s.Feed(ctx, sk, alice, "", 10)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, it := range items {
		got = append(got, it.Message.Uri)
	}
	if !slices.Equal(got, []string{want[1], want[0]}) {
		t.Fatalf("hydrated %v; want only the two readable ones, in skeleton order", got)
	}
	if items[0].Message.Author.Handle == nil && items[0].Message.Author.Did == alice.String() {
		t.Error("handles not added")
	}
}

func TestHomeForOutsiderAndBadParams(t *testing.T) {
	ctx := context.Background()
	s, _ := homeFixture(t)
	items, next, err := s.Feed(ctx, HomeSkeleton{s}, "did:plc:nobody000000000000000000", "", 10)
	if err != nil || len(items) != 0 || next != "" {
		t.Fatalf("outsider's feed = %v, %q, %v; want empty", items, next, err)
	}
	if _, _, err := s.Feed(ctx, HomeSkeleton{s}, alice, "", 101); !errors.Is(err, ErrInvalid) {
		t.Fatalf("limit 101: err = %v", err)
	}
	if _, _, err := s.Feed(ctx, HomeSkeleton{s}, alice, "%%%", 10); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad cursor: err = %v", err)
	}
}

package push

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
	"github.com/adhurjaty/bspoke/backend/internal/indexer"
	"github.com/adhurjaty/bspoke/backend/internal/profiles"
)

const (
	parentSpace = "at:space/did:plc:group0000000000000000000/social.bspoke.group/main"
	space       = "at:space/did:plc:group0000000000000000000/social.bspoke.group/sub"
	alice       = syntax.DID("did:plc:alice0000000000000000000") // the author
	bob         = syntax.DID("did:plc:bob000000000000000000000")
	carol       = syntax.DID("did:plc:carol0000000000000000000") // blocked alice
	dave        = syntax.DID("did:plc:dave00000000000000000000") // app open
	erin        = syntax.DID("did:plc:erin00000000000000000000") // left
	gone        = "ExponentPushToken[gone0000000000]"
)

func tok(d syntax.DID) string { return "ExponentPushToken[" + d.String()[8:20] + "]" }

type fakeHandles map[string]string

func (f fakeHandles) Handle(_ context.Context, did syntax.DID) string { return f[did.String()] }

// fakeExpo records sends and answers like Expo: DeviceNotRegistered for
// the token `gone` in its receipt.
type fakeExpo struct {
	mu       sync.Mutex
	sent     []Message
	receipts int
}

func (f *fakeExpo) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch r.URL.Path {
	case "/send":
		var msgs []Message
		_ = json.NewDecoder(r.Body).Decode(&msgs)
		f.sent = append(f.sent, msgs...)
		var data []map[string]any
		for _, m := range msgs {
			data = append(data, map[string]any{"status": "ok", "id": "ticket-" + m.To})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
	case "/getReceipts":
		f.receipts++
		var in struct{ IDs []string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		data := map[string]any{}
		for _, id := range in.IDs {
			if id == "ticket-"+gone {
				data[id] = map[string]any{"status": "error", "message": "not registered", "details": map[string]any{"error": "DeviceNotRegistered"}}
			} else {
				data[id] = map[string]any{"status": "ok"}
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
	default:
		http.NotFound(w, r)
	}
}

var now = time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)

// fixture: subgroup "Crew" of "Hikers" with a pinned topic; alice, bob,
// carol and dave are in it, erin left. Everyone has a device.
func fixture(t *testing.T) (*Service, *fakeExpo) {
	t.Helper()
	pool := dbtest.Open(t)
	ctx := context.Background()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status) VALUES
	      ('g1', $1, 'key-00001', 'Hikers', 'did:plc:group0000000000000000000', $2, 'ready')`, alice, parentSpace)
	exec(`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status, parent_id) VALUES
	      ('g2', $1, 'key-00002', 'Crew', 'did:plc:group0000000000000000000', $2, 'ready', 'g1')`, alice, space)
	exec(`INSERT INTO topics (group_id, slug, name, position, created_by) VALUES ('g2', 'rides', 'Rides', 1, $1)`, alice)
	for _, d := range []syntax.DID{alice, bob, carol, dave} {
		exec(`INSERT INTO group_members (group_id, did, joined_at) VALUES ('g2', $1, '2026-12-01')`, d)
	}
	exec(`INSERT INTO group_members (group_id, did, joined_at, left_at) VALUES ('g2', $1, '2026-12-01', '2026-12-02')`, erin)
	exec(`INSERT INTO blocks (blocker_did, subject_did) VALUES ($1, $2)`, carol, alice)
	expo := &fakeExpo{}
	srv := httptest.NewServer(expo)
	t.Cleanup(srv.Close)
	s := &Service{
		DB: pool, URL: srv.URL + "/", Now: func() time.Time { return now },
		Handles: fakeHandles{alice.String(): "alice.bspoke.social"},
		Active:  func(did string) bool { return did == dave.String() },
	}
	for _, d := range []syntax.DID{alice, bob, carol, dave, erin} {
		if err := s.Register(ctx, d, tok(d), "android"); err != nil {
			t.Fatal(err)
		}
	}
	return s, expo
}

func addMessage(t *testing.T, s *Service, rkey, topic, text string, sent time.Time) string {
	t.Helper()
	uri := space + "/" + alice.String() + "/social.bspoke.chat.message/" + rkey
	if _, err := s.DB.Exec(context.Background(), `
		INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, seq)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $7, 1)`, uri, space, alice, rkey, topic, text, sent); err != nil {
		t.Fatal(err)
	}
	return uri
}

func TestPushGoesToTheRightDevices(t *testing.T) {
	ctx := context.Background()
	s, expo := fixture(t)
	long := ""
	for range 40 {
		long += "abcde "
	}
	uri := addMessage(t, s, "m1", "rides", long, now.Add(-10*time.Second))
	if err := s.push(ctx, indexer.Change{Op: "create", Space: space, URI: uri, Author: alice.String()}); err != nil {
		t.Fatal(err)
	}
	if len(expo.sent) != 1 {
		t.Fatalf("sent %d pushes, want 1 (bob: not the author, carol blocked her, dave has the app open, erin left): %+v", len(expo.sent), expo.sent)
	}
	m := expo.sent[0]
	if m.To != tok(bob) || m.Title != "Hikers › Crew · #Rides" || m.Data["space"] != space || m.Data["topic"] != "rides" || m.Data["uri"] != uri ||
		m.ChannelID != "messages" || m.Priority != "high" {
		t.Fatalf("push = %+v", m)
	}
	if len([]rune(m.Body)) != len("alice: ")+150 || m.Body[:7] != "alice: " || m.Body[len(m.Body)-3:] != "…" {
		t.Fatalf("body = %q; want the short handle and the text cut to 150 characters", m.Body)
	}
}

func TestPushNamesImagesWhenThereIsNoText(t *testing.T) {
	ctx := context.Background()
	s, expo := fixture(t)
	uri := addMessage(t, s, "m1", "general", "", now.Add(-time.Second))
	images := `[{"cid":"bafkreia","mimeType":"image/jpeg","size":1},{"cid":"bafkreib","mimeType":"image/gif","size":1}]`
	if _, err := s.DB.Exec(ctx, `UPDATE messages SET images = $2 WHERE uri = $1`, uri, images); err != nil {
		t.Fatal(err)
	}
	if err := s.push(ctx, indexer.Change{Op: "create", Space: space, URI: uri, Author: alice.String()}); err != nil {
		t.Fatal(err)
	}
	if len(expo.sent) != 1 || expo.sent[0].Body != "alice: 2 photos" {
		t.Fatalf("sent %+v; want one push reading \"alice: 2 photos\"", expo.sent)
	}
}

func TestPushNamesTheSenderByAlias(t *testing.T) {
	ctx := context.Background()
	s, expo := fixture(t)
	s.Profiles = &profiles.Service{DB: s.DB}
	if _, err := s.Profiles.Put(ctx, alice.String(), "Al 🌱"); err != nil {
		t.Fatal(err)
	}
	uri := addMessage(t, s, "m1", "general", "hi", now.Add(-time.Second))
	if err := s.push(ctx, indexer.Change{Op: "create", Space: space, URI: uri, Author: alice.String()}); err != nil {
		t.Fatal(err)
	}
	if len(expo.sent) != 1 || expo.sent[0].Body != "Al 🌱: hi" {
		t.Fatalf("sent %+v; want one push reading \"Al 🌱: hi\"", expo.sent)
	}
}

func TestImagesLabel(t *testing.T) {
	for stored, want := range map[string]string{
		``:                            "",
		`[]`:                          "",
		`null`:                        "",
		`[{"mimeType":"image/jpeg"}]`: "Photo",
		`[{"mimeType":"image/gif"}]`:  "GIF",
		`[{"mimeType":"image/gif"},{"mimeType":"image/gif"}]`:   "2 GIFs",
		`[{"mimeType":"image/png"},{"mimeType":"image/gif"}]`:   "2 photos",
		`[{"mimeType":"image/jpeg"},{"mimeType":"image/webp"}]`: "2 photos",
	} {
		if got := ImagesLabel([]byte(stored)); got != want {
			t.Errorf("ImagesLabel(%s) = %q, want %q", stored, got, want)
		}
	}
}

func TestAlertGoesToTheGivenAccounts(t *testing.T) {
	s, expo := fixture(t)
	data := map[string]string{"kind": "report", "space": space}
	if err := s.alert(context.Background(), []string{bob.String(), dave.String()}, "New report in Crew", "Spam: hi", data); err != nil {
		t.Fatal(err)
	}
	var to []string
	for _, m := range expo.sent {
		to = append(to, m.To)
		if m.Title != "New report in Crew" || m.Body != "Spam: hi" || m.Data["kind"] != "report" || m.Data["space"] != space {
			t.Fatalf("push = %+v", m)
		}
	}
	slices.Sort(to)
	if want := []string{tok(bob), tok(dave)}; !slices.Equal(to, want) {
		t.Fatalf("sent to %v, want %v (dave too: an alert ignores the open app)", to, want)
	}
}

func TestNoPushForOldOrHiddenMessages(t *testing.T) {
	ctx := context.Background()
	s, expo := fixture(t)
	old := addMessage(t, s, "m1", "general", "backfilled", now.Add(-time.Hour))
	down := addMessage(t, s, "m2", "general", "taken down", now)
	if _, err := s.DB.Exec(ctx, `UPDATE messages SET taken_down_at = now() WHERE uri = $1`, down); err != nil {
		t.Fatal(err)
	}
	for _, uri := range []string{old, down, space + "/missing"} {
		if err := s.push(ctx, indexer.Change{Op: "create", Space: space, URI: uri}); err != nil {
			t.Fatal(err)
		}
	}
	if len(expo.sent) != 0 {
		t.Fatalf("sent %+v; want nothing", expo.sent)
	}
	// Notify ignores edits and deletes, and never blocks without Start.
	s.Notify(ctx, []indexer.Change{{Op: "update", URI: old}, {Op: "delete", URI: old}, {Op: "create", URI: old}})
}

func TestStaleTokensAreDropped(t *testing.T) {
	ctx := context.Background()
	s, expo := fixture(t)
	if err := s.Register(ctx, bob, gone, "android"); err != nil { // bob's second device, since uninstalled
		t.Fatal(err)
	}
	pending := map[string]string{"ticket-" + gone: gone, "ticket-" + tok(bob): tok(bob)}
	s.checkReceiptsNow(ctx, pending)
	if expo.receipts != 1 {
		t.Fatalf("%d receipt calls", expo.receipts)
	}
	var tokens []string
	rows, _ := s.DB.Query(ctx, `SELECT token FROM push_tokens WHERE did = $1`, bob)
	for rows.Next() {
		var tk string
		_ = rows.Scan(&tk)
		tokens = append(tokens, tk)
	}
	if !slices.Equal(tokens, []string{tok(bob)}) {
		t.Fatalf("bob's tokens = %v; want the uninstalled one dropped", tokens)
	}
	if st := s.Stats(); st.TokensDropped != 1 || st.NotDelivered != 0 {
		t.Fatalf("stats = %+v; want 1 token dropped, no failures", st)
	}
}

func TestRegister(t *testing.T) {
	ctx := context.Background()
	s, _ := fixture(t)
	for _, bad := range []string{"", "nope", "ExponentPushToken[]", "ExponentPushToken[a b]"} {
		if err := s.Register(ctx, bob, bad, "android"); !errors.Is(err, ErrInvalid) {
			t.Errorf("token %q: err = %v", bad, err)
		}
	}
	if err := s.Register(ctx, bob, tok(bob), "web"); !errors.Is(err, ErrInvalid) {
		t.Errorf("platform web: err = %v", err)
	}
	// The same device signed in as carol takes the token over; bob's
	// unregister then can't remove carol's.
	if err := s.Register(ctx, carol, tok(bob), "ios"); err != nil {
		t.Fatal(err)
	}
	if err := s.Unregister(ctx, bob, tok(bob)); err != nil {
		t.Fatal(err)
	}
	var owner string
	if err := s.DB.QueryRow(ctx, `SELECT did FROM push_tokens WHERE token = $1`, tok(bob)).Scan(&owner); err != nil || owner != carol.String() {
		t.Fatalf("token belongs to %q, %v; want carol", owner, err)
	}
	if err := s.Unregister(ctx, carol, tok(bob)); err != nil {
		t.Fatal(err)
	}
	var n int
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM push_tokens WHERE token = $1`, tok(bob)).Scan(&n)
	if n != 0 {
		t.Fatal("unregister left the token")
	}
}

// A message the reconciler recovered long after it was sent is shown but
// not pushed; edits and deletes never push.
func TestNotifyQueuesOnlyNewCreates(t *testing.T) {
	s := &Service{queue: make(chan indexer.Change, 4)}
	s.Notify(context.Background(), []indexer.Change{
		{Op: "create", URI: "new"},
		{Op: "create", URI: "recovered", Backfill: true},
		{Op: "update", URI: "edited"},
		{Op: "delete", URI: "deleted"},
	})
	if len(s.queue) != 1 || (<-s.queue).URI != "new" {
		t.Fatal("want only the new message queued")
	}
	s.queue = make(chan indexer.Change) // full
	s.Notify(context.Background(), []indexer.Change{{Op: "create", URI: "x"}})
	if st := s.Stats(); st.QueueDropped != 1 {
		t.Fatalf("stats = %+v; want 1 dropped", st)
	}
}

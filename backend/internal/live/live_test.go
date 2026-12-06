package live

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/coder/websocket"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
	"github.com/adhurjaty/bspoke/backend/internal/indexer"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

const (
	space = "at:space/did:plc:group0000000000000000000/social.bspoke.group/main"
	alice = "did:plc:alice0000000000000000000"
	bob   = "did:plc:bob000000000000000000000" // removed
	carol = "did:plc:carol0000000000000000000" // never a member
)

// fakeValidator accepts "token:<did>" for the getMessages method only.
type fakeValidator struct{}

func (fakeValidator) Validate(_ context.Context, token string, lxm *syntax.NSID) (syntax.DID, error) {
	did, ok := strings.CutPrefix(token, "token:")
	if !ok || lxm == nil || *lxm != authLXM {
		return "", errors.New("bad token")
	}
	return syntax.DID(did), nil
}

type fakeViews map[string]*bspoke.ChatDefs_MessageView

func (f fakeViews) View(_ context.Context, uri string) (*bspoke.ChatDefs_MessageView, error) {
	return f[uri], nil
}

func setup(t *testing.T) (*Hub, string) {
	t.Helper()
	pool := dbtest.Open(t)
	ctx := context.Background()
	for _, q := range []string{
		`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status)
		 VALUES ('g1', '` + alice + `', 'key-00001', 'G', 'did:plc:group0000000000000000000', '` + space + `', 'ready')`,
		`INSERT INTO group_members (group_id, did, joined_at) VALUES ('g1', '` + alice + `', '2026-12-01')`,
		`INSERT INTO group_members (group_id, did, joined_at, left_at) VALUES ('g1', '` + bob + `', '2026-12-01', '2026-12-02')`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	h := &Hub{DB: pool, Validator: fakeValidator{}, Views: fakeViews{"m1": {Uri: "m1", Text: "hi", Author: &bspoke.ChatDefs_AuthorView{Did: alice, IsMember: true}}}}
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return h, "ws" + strings.TrimPrefix(srv.URL, "http")
}

func dial(t *testing.T, url, token string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseNow() })
	if err := c.Write(ctx, websocket.MessageText, []byte(`{"type":"auth","token":"`+token+`"}`)); err != nil {
		t.Fatal(err)
	}
	return c
}

func read(t *testing.T, c *websocket.Conn, wait time.Duration) (Event, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), wait)
	defer cancel()
	_, data, err := c.Read(ctx)
	if err != nil {
		return Event{}, err
	}
	var ev Event
	return ev, json.Unmarshal(data, &ev)
}

func waitConnected(t *testing.T, h *Hub, n int) {
	t.Helper()
	for i := 0; i < 100 && h.Connected() != n; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if h.Connected() != n {
		t.Fatalf("%d connected, want %d", h.Connected(), n)
	}
}

func TestMembersGetChanges(t *testing.T) {
	h, url := setup(t)
	a, b, c := dial(t, url, "token:"+alice), dial(t, url, "token:"+bob), dial(t, url, "token:"+carol)
	for _, conn := range []*websocket.Conn{a, b, c} {
		if ev, err := read(t, conn, 2*time.Second); err != nil || ev.Type != "ready" {
			t.Fatalf("first frame = %+v, %v; want ready", ev, err)
		}
	}
	waitConnected(t, h, 3)

	h.Publish(context.Background(), []indexer.Change{
		{Op: "create", Space: space, URI: "m1"},
		{Op: "delete", Space: space, URI: "m0"},
		{Op: "update", Space: space, URI: "gone"}, // deleted by the time it's hydrated
	})
	ev, err := read(t, a, 2*time.Second)
	if err != nil || ev.Type != "message" || ev.Op != "create" || ev.Message == nil || ev.Message.Text != "hi" || ev.Space != space {
		t.Fatalf("alice got %+v, %v", ev, err)
	}
	if ev, err = read(t, a, 2*time.Second); err != nil || ev.Op != "delete" || ev.URI != "m0" || ev.Message != nil {
		t.Fatalf("alice got %+v, %v; want the delete", ev, err)
	}
	if ev, err = read(t, a, 2*time.Second); err != nil || ev.Op != "delete" || ev.URI != "gone" {
		t.Fatalf("alice got %+v, %v; want an update of a vanished message sent as a delete", ev, err)
	}
	for name, conn := range map[string]*websocket.Conn{"removed bob": b, "stranger carol": c} {
		if ev, err := read(t, conn, 200*time.Millisecond); err == nil {
			t.Fatalf("%s got %+v", name, ev)
		}
	}
}

func TestBadAuthIsRefused(t *testing.T) {
	h, url := setup(t)
	for _, tok := range []string{"nope", ""} {
		c := dial(t, url, tok)
		_, err := read(t, c, 2*time.Second)
		if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
			t.Fatalf("token %q: err = %v, want a policy-violation close", tok, err)
		}
	}
	if h.Connected() != 0 {
		t.Fatalf("%d connected after refusals", h.Connected())
	}
}

func TestPresenceAndBlocks(t *testing.T) {
	h, url := setup(t)
	ctx := context.Background()
	const dave = "did:plc:dave00000000000000000000"
	for _, q := range []string{
		`INSERT INTO group_members (group_id, did, joined_at) VALUES ('g1', '` + dave + `', '2026-12-01')`,
		`INSERT INTO blocks (blocker_did, subject_did) VALUES ('` + dave + `', '` + alice + `')`,
	} {
		if _, err := h.DB.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	a, d := dial(t, url, "token:"+alice), dial(t, url, "token:"+dave)
	for _, conn := range []*websocket.Conn{a, d} {
		if ev, err := read(t, conn, 2*time.Second); err != nil || ev.Type != "ready" {
			t.Fatalf("first frame = %+v, %v", ev, err)
		}
	}
	waitConnected(t, h, 2)
	if !h.Active(alice) || h.Active(carol) {
		t.Fatal("a new socket should count as active; a stranger with none as not")
	}
	wctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := a.Write(wctx, websocket.MessageText, []byte(`{"type":"presence","active":false}`)); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100 && h.Active(alice); i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if h.Active(alice) {
		t.Fatal("still active after presence false")
	}
	if err := a.Write(wctx, websocket.MessageText, []byte(`{"type":"presence","active":true}`)); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100 && !h.Active(alice); i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if !h.Active(alice) {
		t.Fatal("not active after presence true")
	}

	// dave blocked alice: her message reaches her socket, not his; a
	// takedown's delete (no author) reaches both.
	h.Publish(ctx, []indexer.Change{{Op: "create", Space: space, URI: "m1", Author: alice}})
	if ev, err := read(t, a, 2*time.Second); err != nil || ev.URI != "m1" {
		t.Fatalf("alice got %+v, %v", ev, err)
	}
	// (A timed-out read closes the socket, so dave's check is that his next
	// frame is the delete, not the create.)
	h.Hide(ctx, space, "m1")
	for name, conn := range map[string]*websocket.Conn{"alice": a, "dave": d} {
		if ev, err := read(t, conn, 2*time.Second); err != nil || ev.Op != "delete" || ev.URI != "m1" {
			t.Fatalf("%s got %+v, %v; want the takedown's delete (and dave nothing before it)", name, ev, err)
		}
	}
}

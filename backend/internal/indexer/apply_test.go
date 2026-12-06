package indexer

import (
	"context"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/jetstream"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
)

const (
	space  = "at:space/did:plc:group0000000000000000000/social.bspoke.group/main"
	alice  = "did:plc:alice0000000000000000000"
	bob    = "did:plc:bob000000000000000000000"
	stray  = "at:space/did:plc:other0000000000000000000/social.bspoke.group/main"
	joined = "2026-12-01T10:00:00Z"
)

// fixture: one group; alice has been a member since `joined`; bob was a
// member for one hour from `joined` and then removed.
func fixture(t *testing.T) (*Indexer, *pgxpool.Pool) {
	t.Helper()
	pool := dbtest.Open(t)
	ctx := context.Background()
	for _, q := range []string{
		`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status)
		 VALUES ('g1', '` + alice + `', 'key-00001', 'G', 'did:plc:group0000000000000000000', '` + space + `', 'ready')`,
		`INSERT INTO group_members (group_id, did, joined_at) VALUES ('g1', '` + alice + `', '` + joined + `')`,
		`INSERT INTO group_members (group_id, did, joined_at, left_at, removed_by)
		 VALUES ('g1', '` + bob + `', '` + joined + `', '` + joined + `'::timestamptz + interval '1 hour', '` + alice + `')`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	return &Indexer{cfg: Config{DB: pool}}, pool
}

var base, _ = time.Parse(time.RFC3339, joined)

// rkey is a TID for base+offset.
func rkey(offset time.Duration) string { return syntax.NewTIDFromTime(base.Add(offset), 0).String() }

func ev(seq uint64, sp, did string, op jetstream.Operation, rk string, rec map[string]any) jetstream.Event {
	return jetstream.Event{
		Space: sp, DID: did, Seq: seq, TimeUS: base.Add(time.Duration(seq) * time.Second).UnixMicro(), Kind: jetstream.KindCommit,
		Commit: &jetstream.Commit{Operation: op, Collection: messageNSID, Rkey: rk, CID: "cid", Record: rec},
	}
}

func msg(text string) map[string]any {
	return map[string]any{"$type": messageNSID, "text": text, "topic": "plans", "createdAt": "2026-12-01T10:05:00.000Z"}
}

type row struct {
	text, topic     string
	edited, deleted bool
	seq             int64
}

func get(t *testing.T, pool *pgxpool.Pool, author, rk string) (row, bool) {
	t.Helper()
	var r row
	err := pool.QueryRow(context.Background(), `
		SELECT text, topic, edited_at IS NOT NULL, deleted_at IS NOT NULL, seq FROM messages WHERE uri = $1`,
		space+"/"+author+"/"+messageNSID+"/"+rk).Scan(&r.text, &r.topic, &r.edited, &r.deleted, &r.seq)
	if err != nil {
		return r, false
	}
	return r, true
}

func count(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM messages`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestCreateEditDelete(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	a, b := rkey(5*time.Minute), rkey(6*time.Minute)
	stream := []jetstream.Event{
		ev(10, space, alice, jetstream.OpCreate, a, msg("hello")),
		ev(11, space, alice, jetstream.OpCreate, b, msg("bye")),
		ev(12, space, alice, jetstream.OpUpdate, a, msg("hello!")),
		ev(13, space, alice, jetstream.OpDelete, b, nil),
	}
	var changes []Change
	ix.cfg.OnChange = func(_ context.Context, cs []Change) { changes = append(changes, cs...) }
	if err := ix.apply(ctx, stream, 13); err != nil {
		t.Fatal(err)
	}
	if len(changes) != 4 || changes[0].Op != "create" || changes[2].Op != "update" || changes[3].Op != "delete" || changes[3].Space != space {
		t.Fatalf("changes = %+v; want create, create, update, delete", changes)
	}
	changes = nil
	if r, ok := get(t, pool, alice, a); !ok || r.text != "hello!" || r.topic != "plans" || !r.edited || r.deleted {
		t.Fatalf("edited message = %+v, %v", r, ok)
	}
	if r, ok := get(t, pool, alice, b); !ok || r.text != "" || !r.deleted {
		t.Fatalf("deleted message = %+v, %v; want a tombstone", r, ok)
	}
	if c, _ := ix.cursor(ctx); c != 13 {
		t.Fatalf("cursor = %d, want 13", c)
	}

	// A replay from seq 0 (what S5 saw: the create comes again, then the
	// delete) changes nothing, and neither does a batch replayed after a
	// crash; the cursor never moves back.
	if err := ix.apply(ctx, stream, 13); err != nil {
		t.Fatal(err)
	}
	if err := ix.apply(ctx, stream[:2], 11); err != nil {
		t.Fatal(err)
	}
	if r, _ := get(t, pool, alice, b); r.text != "" || !r.deleted {
		t.Fatalf("after replay, deleted message = %+v; want it to stay deleted", r)
	}
	if r, _ := get(t, pool, alice, a); r.text != "hello!" {
		t.Fatalf("after replay, edited message = %+v", r)
	}
	if c, _ := ix.cursor(ctx); c != 13 {
		t.Fatalf("cursor = %d after replay, want 13", c)
	}
	if len(changes) != 0 {
		t.Fatalf("replays reported changes %+v; live clients would see duplicates", changes)
	}
	if n := count(t, pool); n != 2 {
		t.Fatalf("%d rows, want 2", n)
	}

	// A rejoin backfill later re-delivers the edited message as a create with
	// a new seq: it's still marked edited.
	if err := ix.apply(ctx, []jetstream.Event{ev(40, space, alice, jetstream.OpCreate, a, msg("hello!"))}, 40); err != nil {
		t.Fatal(err)
	}
	if r, _ := get(t, pool, alice, a); !r.edited || r.seq != 40 {
		t.Fatalf("after backfill = %+v", r)
	}
}

func TestMembershipPeriods(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	during, after, before := rkey(30*time.Minute), rkey(2*time.Hour), rkey(-time.Hour)
	slack := rkey(-30 * time.Second) // within clockSlack of joining
	err := ix.apply(ctx, []jetstream.Event{
		ev(1, space, bob, jetstream.OpCreate, during, msg("while a member")),
		ev(2, space, bob, jetstream.OpCreate, after, msg("after removal")),
		ev(3, space, alice, jetstream.OpCreate, before, msg("before joining")),
		ev(4, space, alice, jetstream.OpCreate, slack, msg("clock skew")),
		ev(5, space, "did:plc:stranger000000000000000", jetstream.OpCreate, during, msg("never a member")),
	}, 5)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := get(t, pool, bob, during); !ok {
		t.Error("removed member's message from their membership was dropped; M2-D5 keeps it")
	}
	if _, ok := get(t, pool, bob, after); ok {
		t.Error("message written after removal was indexed")
	}
	if _, ok := get(t, pool, alice, before); ok {
		t.Error("message written before joining was indexed")
	}
	if _, ok := get(t, pool, alice, slack); !ok {
		t.Error("message within the clock slack was dropped")
	}
	if n := count(t, pool); n != 2 {
		t.Fatalf("%d rows, want 2", n)
	}
}

func TestIgnored(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	ok := rkey(10 * time.Minute)
	other := ev(1, space, alice, jetstream.OpCreate, ok, msg("x"))
	other.Commit.Collection = "social.bspoke.group.member"
	tooLong := make([]byte, 20001)
	for i := range tooLong {
		tooLong[i] = 'a'
	}
	err := ix.apply(ctx, []jetstream.Event{
		other, // not a message
		ev(2, stray, alice, jetstream.OpCreate, ok, msg("x")),                                // not one of our groups
		ev(3, space, alice, jetstream.OpCreate, "not-a-tid", msg("x")),                       // bad rkey
		ev(4, space, alice, jetstream.OpCreate, ok, map[string]any{"text": string(tooLong)}), // too long
		ev(5, space, alice, jetstream.OpDelete, rkey(time.Hour), nil),                        // unknown message
		{Space: space, DID: alice, Seq: 6, Kind: jetstream.KindSync, Sync: &jetstream.Sync{DID: alice}},
	}, 6)
	if err != nil {
		t.Fatal(err)
	}
	if n := count(t, pool); n != 0 {
		t.Fatalf("%d rows, want none", n)
	}

	// A missing or invalid topic means the default.
	if err := ix.apply(ctx, []jetstream.Event{ev(7, space, alice, jetstream.OpCreate, ok, map[string]any{"text": "t", "topic": "a b"})}, 7); err != nil {
		t.Fatal(err)
	}
	if r, _ := get(t, pool, alice, ok); r.topic != "general" {
		t.Fatalf("topic = %q, want general", r.topic)
	}
}

// A takedown (M4-D2) is the backend's, not the record's: a later edit or a
// replay updates the row but never clears it.
func TestTakedownSurvivesEdits(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	a := rkey(5 * time.Minute)
	var changes []Change
	ix.cfg.OnChange = func(_ context.Context, cs []Change) { changes = append(changes, cs...) }
	if err := ix.apply(ctx, []jetstream.Event{ev(10, space, alice, jetstream.OpCreate, a, msg("rude"))}, 10); err != nil {
		t.Fatal(err)
	}
	if len(changes) != 1 || changes[0].Author != alice {
		t.Fatalf("changes = %+v; want one, with the author", changes)
	}
	uri := space + "/" + alice + "/" + messageNSID + "/" + a
	if _, err := pool.Exec(ctx, `UPDATE messages SET taken_down_at = now(), taken_down_by = $2 WHERE uri = $1`, uri, alice); err != nil {
		t.Fatal(err)
	}
	if err := ix.apply(ctx, []jetstream.Event{ev(11, space, alice, jetstream.OpUpdate, a, msg("still rude"))}, 11); err != nil {
		t.Fatal(err)
	}
	var text string
	var down bool
	if err := pool.QueryRow(ctx, `SELECT text, taken_down_at IS NOT NULL FROM messages WHERE uri = $1`, uri).Scan(&text, &down); err != nil {
		t.Fatal(err)
	}
	if text != "still rude" || !down {
		t.Fatalf("after an edit: text %q, taken down %v; want the edit applied and still taken down", text, down)
	}
}

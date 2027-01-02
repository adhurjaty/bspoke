package indexer

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/bluesky-social/jetstream-spaces/jetstream"
	"github.com/jackc/pgx/v5/pgxpool"
)

// storedRecord is messages.record for alice's rkey, decoded (nil if NULL).
func storedRecord(t *testing.T, pool *pgxpool.Pool, rk string) map[string]any {
	t.Helper()
	var b []byte
	if err := pool.QueryRow(context.Background(), `SELECT record FROM messages WHERE rkey = $1`, rk).Scan(&b); err != nil {
		t.Fatal(err)
	}
	if b == nil {
		return nil
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

// rich is a message with fields the backend doesn't read.
func rich(text string) map[string]any {
	m := msg(text)
	m["facets"] = []any{map[string]any{
		"index":    map[string]any{"byteStart": float64(0), "byteEnd": float64(2)},
		"features": []any{map[string]any{"$type": "app.bsky.richtext.facet#link", "uri": "https://example.com"}},
	}}
	m["fromANewerApp"] = map[string]any{"nested": true}
	return m
}

func TestRecordAsWritten(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	a := rkey(5 * time.Minute)
	if err := ix.apply(ctx, []jetstream.Event{ev(10, space, alice, jetstream.OpCreate, a, rich("hi"))}, 10); err != nil {
		t.Fatal(err)
	}
	if got := storedRecord(t, pool, a); !reflect.DeepEqual(got, rich("hi")) {
		t.Fatalf("record = %v; want it as written", got)
	}
	if err := ix.apply(ctx, []jetstream.Event{ev(11, space, alice, jetstream.OpUpdate, a, msg("edited"))}, 11); err != nil {
		t.Fatal(err)
	}
	if got := storedRecord(t, pool, a); !reflect.DeepEqual(got, msg("edited")) {
		t.Fatalf("after the edit, record = %v", got)
	}
	if err := ix.apply(ctx, []jetstream.Event{ev(12, space, alice, jetstream.OpDelete, a, nil)}, 12); err != nil {
		t.Fatal(err)
	}
	if got := storedRecord(t, pool, a); got != nil {
		t.Fatalf("a deleted message kept its record: %v", got)
	}
}

func TestReconcileBackfillsRecords(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	a, b := rkey(5*time.Minute), rkey(6*time.Minute)
	if err := ix.apply(ctx, []jetstream.Event{
		ev(10, space, alice, jetstream.OpCreate, a, rich("from before records")),
		ev(11, space, alice, jetstream.OpCreate, b, msg("has one")),
	}, 20); err != nil {
		t.Fatal(err)
	}
	// As if indexed before the column existed; the writer is otherwise up to date.
	old := base.Add(time.Hour)
	rev := tid(old)
	for _, q := range []string{
		`UPDATE messages SET record = NULL WHERE rkey = '` + a + `'`,
		`INSERT INTO reconcile_writers (space, author_did, rev) VALUES ('` + space + `', '` + alice + `', '` + rev + `')`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	f := &fakeTruth{
		ws: []writerRev{{author: alice, rev: rev}},
		ops: map[string][]recordOp{alice: {
			{collection: messageNSID, rev: tid(old.Add(-time.Minute)), rkey: a, cid: "cid", value: rich("from before records")},
			{collection: messageNSID, rev: rev, rkey: b, cid: "cid", value: msg("has one")},
		}},
		calls: map[string][]string{},
	}
	ix.truth = f
	var changes []Change
	ix.cfg.OnChange = func(_ context.Context, cs []Change) { changes = append(changes, cs...) }

	ix.reconcileOnce(ctx, false) // a quick run leaves it to the full one
	if len(f.calls[alice]) != 0 || storedRecord(t, pool, a) != nil {
		t.Fatalf("quick run: calls %v, record %v", f.calls[alice], storedRecord(t, pool, a))
	}
	ix.reconcileOnce(ctx, true)
	if !reflect.DeepEqual(f.calls[alice], []string{""}) {
		t.Fatalf("full run read since %q; want from the start", f.calls[alice])
	}
	if got := storedRecord(t, pool, a); !reflect.DeepEqual(got, rich("from before records")) {
		t.Fatalf("backfilled record = %v", got)
	}
	if len(changes) != 0 {
		t.Fatalf("a backfill isn't a change members see: %+v", changes)
	}
	ix.reconcileOnce(ctx, true) // nothing left to backfill: back to reading since the saved rev
	if got := f.calls[alice]; len(got) != 1 {
		t.Fatalf("after the backfill, calls = %q; want none (the writer hasn't moved)", got)
	}
}

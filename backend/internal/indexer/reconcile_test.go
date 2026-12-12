package indexer

import (
	"context"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/jetstream"
)

// fakeTruth is a space on a pretend PDS.
type fakeTruth struct {
	ws    []writerRev
	ops   map[string][]recordOp // by author
	calls map[string][]string   // author -> the since values asked for
	gone  map[string]bool       // authors whose repo was deleted
}

func (f *fakeTruth) open(context.Context, string) (truthSpace, error) { return f, nil }
func (f *fakeTruth) writers(context.Context) ([]writerRev, error)     { return f.ws, nil }
func (f *fakeTruth) chatOps(_ context.Context, author, since string) ([]recordOp, error) {
	f.calls[author] = append(f.calls[author], since)
	if f.gone[author] {
		return nil, errRepoGone
	}
	var out []recordOp
	for _, op := range f.ops[author] {
		if since == "" || op.rev > since {
			out = append(out, op)
		}
	}
	return out, nil
}

func tid(t time.Time) string { return syntax.NewTIDFromTime(t, 0).String() }

func savedRev(t *testing.T, ix *Indexer, author string) string {
	t.Helper()
	var rev string
	_ = ix.cfg.DB.QueryRow(context.Background(), `SELECT rev FROM reconcile_writers WHERE space = $1 AND author_did = $2`, space, author).Scan(&rev)
	return rev
}

func TestReconcile(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	ok, stale, gone, ahead := rkey(5*time.Minute), rkey(6*time.Minute), rkey(7*time.Minute), rkey(8*time.Minute)
	missed, fresh := rkey(9*time.Minute), syntax.NewTIDFromTime(time.Now(), 0).String()
	// What the stream delivered (cursor 20); "ahead" was changed at the
	// cursor itself, so the stream is as far as the reconciler.
	if err := ix.apply(ctx, []jetstream.Event{
		ev(10, space, alice, jetstream.OpCreate, ok, msg("fine")),
		ev(11, space, alice, jetstream.OpCreate, stale, msg("before the edit")),
		ev(12, space, alice, jetstream.OpCreate, gone, msg("deleted on the PDS")),
		ev(20, space, alice, jetstream.OpCreate, ahead, msg("stream is here")),
	}, 20); err != nil {
		t.Fatal(err)
	}

	old := base.Add(time.Hour) // long past the grace period
	edited := msg("after the edit")
	f := &fakeTruth{
		ws: []writerRev{{author: alice, rev: tid(time.Now())}, {author: bob, rev: tid(old), removed: true}},
		ops: map[string][]recordOp{alice: {
			{collection: messageNSID, rev: tid(old), rkey: ok, cid: "cid", value: msg("fine")},
			{collection: messageNSID, rev: tid(old), rkey: stale, cid: "cid", value: msg("before the edit")},
			{collection: messageNSID, rev: tid(old.Add(time.Second)), rkey: stale, cid: "cid-edited", value: edited},
			{collection: messageNSID, rev: tid(old), rkey: gone, cid: "cid", value: msg("deleted on the PDS")},
			{collection: messageNSID, rev: tid(old.Add(2 * time.Second)), rkey: gone},
			{collection: messageNSID, rev: tid(old), rkey: ahead, cid: "cid-other", value: msg("something else")},
			{collection: messageNSID, rev: tid(old.Add(3 * time.Second)), rkey: missed, cid: "cid", value: msg("never streamed")},
			{collection: messageNSID, rev: tid(time.Now()), rkey: fresh, cid: "cid", value: msg("just sent")},
		}},
		calls: map[string][]string{},
	}
	ix.truth = f
	var changes []Change
	ix.cfg.OnChange = func(_ context.Context, cs []Change) { changes = append(changes, cs...) }

	ix.reconcileOnce(ctx, true)

	got := map[string]Change{}
	for _, c := range changes {
		got[c.URI[len(c.URI)-len(ok):]] = c
	}
	if len(changes) != 3 || got[stale].Op != "update" || got[gone].Op != "delete" || got[missed].Op != "create" {
		t.Fatalf("changes = %+v; want update (stale), delete (gone), create (missed)", changes)
	}
	if !got[missed].Backfill {
		t.Fatal("a message recovered hours late should be marked Backfill (not pushed)")
	}
	if r, _ := get(t, pool, alice, stale); r.text != "after the edit" || !r.edited || r.seq != 20 {
		t.Fatalf("stale = %+v; want the edit, written at the cursor", r)
	}
	if r, _ := get(t, pool, alice, gone); !r.deleted {
		t.Fatalf("gone = %+v; want a tombstone", r)
	}
	if r, ok := get(t, pool, alice, missed); !ok || r.text != "never streamed" {
		t.Fatalf("missed = %+v, %v", r, ok)
	}
	if r, _ := get(t, pool, alice, ahead); r.text != "stream is here" {
		t.Fatalf("ahead = %+v; the stream's copy should stand", r)
	}
	if _, ok := get(t, pool, alice, fresh); ok {
		t.Fatal("a message inside the grace period was repaired")
	}
	if len(f.calls[bob]) != 0 {
		t.Fatal("a removed writer was read")
	}
	// The fresh op keeps alice unsettled: no revision saved, so the next run
	// reads her again from the start.
	if rev := savedRev(t, ix, alice); rev != "" {
		t.Fatalf("saved rev %q with a change still in the grace period", rev)
	}
	if s := ix.ReconcileStats(); s.Repairs != 3 || s.RepairsTotal != 3 || s.Spaces != 1 || s.Errors != 0 {
		t.Fatalf("stats = %+v", s)
	}

	// Later: the stream delivers the fresh message, and the grace period is
	// over. The next run repairs nothing and saves alice's revision; the run
	// after that doesn't read her at all.
	if err := ix.apply(ctx, []jetstream.Event{ev(21, space, alice, jetstream.OpCreate, fresh, msg("just sent"))}, 21); err != nil {
		t.Fatal(err)
	}
	f.ops[alice][len(f.ops[alice])-1].rev = tid(old.Add(4 * time.Second))
	f.ops[alice][5] = recordOp{collection: messageNSID, rev: tid(old), rkey: ahead, cid: "cid", value: msg("stream is here")} // the PDS caught up with "ahead"
	f.ws[0].rev = tid(old.Add(4 * time.Second))
	changes = nil
	ix.reconcileOnce(ctx, true)
	if len(changes) != 0 {
		t.Fatalf("second run changed %+v", changes)
	}
	if rev := savedRev(t, ix, alice); rev != f.ws[0].rev {
		t.Fatalf("saved rev = %q, want %q", rev, f.ws[0].rev)
	}
	calls := len(f.calls[alice])
	ix.reconcileOnce(ctx, true)
	if len(f.calls[alice]) != calls {
		t.Fatal("a writer whose revision didn't move was read again")
	}
	if s := ix.ReconcileStats(); s.Repairs != 0 || s.RepairsTotal != 3 {
		t.Fatalf("stats after quiet runs = %+v", s)
	}
}

// TestReconcileSkipsWhileRebuilding: with the cursor at 0 (nothing indexed,
// or a rebuild under way) the reconciler waits.
// A writer whose account was deleted (listOps says RepoNotFound) is
// skipped; the space's other writers are still checked.
func TestReconcileSkipsDeletedRepo(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	if err := ix.apply(ctx, []jetstream.Event{ev(10, space, alice, jetstream.OpCreate, rkey(5*time.Minute), msg("seen"))}, 10); err != nil {
		t.Fatal(err)
	}
	old := base.Add(time.Hour)
	missed := rkey(9 * time.Minute)
	ix.truth = &fakeTruth{
		ws:    []writerRev{{author: bob, rev: tid(old)}, {author: alice, rev: tid(old)}},
		ops:   map[string][]recordOp{alice: {{collection: messageNSID, rev: tid(old), rkey: missed, cid: "cid", value: msg("never streamed")}}},
		calls: map[string][]string{},
		gone:  map[string]bool{bob: true},
	}
	ix.reconcileOnce(ctx, true)
	if s := ix.ReconcileStats(); s.Errors != 0 || s.Repairs != 1 {
		t.Fatalf("stats = %+v; want no errors and alice's message repaired", s)
	}
	if _, ok := get(t, pool, alice, missed); !ok {
		t.Fatal("alice's missed message wasn't repaired")
	}
	if rev := savedRev(t, ix, bob); rev != "" {
		t.Fatalf("saved rev %q for a deleted repo", rev)
	}
}

func TestReconcileSkipsWhileRebuilding(t *testing.T) {
	ix, _ := fixture(t)
	f := &fakeTruth{ws: []writerRev{{author: alice, rev: tid(base)}}, ops: map[string][]recordOp{}, calls: map[string][]string{}}
	ix.truth = f
	ix.reconcileOnce(context.Background(), true)
	if len(f.calls[alice]) != 0 {
		t.Fatal("reconciled with the cursor at 0")
	}
}

package indexer

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/bluesky-social/jetstream-spaces/jetstream"
)

func savedCursor(t *testing.T, ix *Indexer) (int64, *string) {
	t.Helper()
	var seq int64
	var id *string
	if err := ix.cfg.DB.QueryRow(context.Background(), `SELECT seq, archive_id FROM sync_cursors WHERE name = $1`, cursorName).Scan(&seq, &id); err != nil {
		t.Fatal(err)
	}
	return seq, id
}

func TestStartCursor(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)

	// First start: nothing saved.
	if seq, err := ix.startCursor(ctx, "A"); err != nil || seq != 0 {
		t.Fatalf("first start = %d, %v; want 0", seq, err)
	}
	if _, id := savedCursor(t, ix); id == nil || *id != "A" {
		t.Fatalf("archive id = %v, want A", id)
	}

	// Index two messages in archive A.
	a, b := rkey(5*time.Minute), rkey(6*time.Minute)
	if err := ix.apply(ctx, []jetstream.Event{
		ev(10, space, alice, jetstream.OpCreate, a, msg("hello")),
		ev(11, space, alice, jetstream.OpCreate, b, msg("bye")),
	}, 11); err != nil {
		t.Fatal(err)
	}
	if seq, err := ix.startCursor(ctx, "A"); err != nil || seq != 11 {
		t.Fatalf("same archive = %d, %v; want 11", seq, err)
	}

	// A cursor saved before archive IDs were kept is adopted, not reset.
	if _, err := pool.Exec(ctx, `UPDATE sync_cursors SET archive_id = NULL`); err != nil {
		t.Fatal(err)
	}
	if seq, err := ix.startCursor(ctx, "A"); err != nil || seq != 11 {
		t.Fatalf("adopted = %d, %v; want 11", seq, err)
	}
	if _, id := savedCursor(t, ix); id == nil || *id != "A" {
		t.Fatalf("archive id after adopting = %v, want A", id)
	}

	// A new archive: back to 0, and every row's seq too, so the new
	// archive's (lower) numbers aren't refused.
	if seq, err := ix.startCursor(ctx, "B"); err != nil || seq != 0 {
		t.Fatalf("new archive = %d, %v; want 0", seq, err)
	}
	if seq, id := savedCursor(t, ix); seq != 0 || id == nil || *id != "B" {
		t.Fatalf("saved cursor = %d, %v; want 0, B", seq, id)
	}
	if r, _ := get(t, pool, alice, a); r.seq != 0 || r.text != "hello" {
		t.Fatalf("row after rebuild start = %+v; want seq 0, text kept", r)
	}
}

// TestRebuildReplay: after a new archive, its replay (lower seqs) restores
// what's missing and applies edits and deletes, but reports only real
// changes, so old messages aren't pushed or broadcast again.
func TestRebuildReplay(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	a, b, gone, missed := rkey(5*time.Minute), rkey(6*time.Minute), rkey(7*time.Minute), rkey(8*time.Minute)
	if _, err := ix.startCursor(ctx, "A"); err != nil {
		t.Fatal(err)
	}
	if err := ix.apply(ctx, []jetstream.Event{
		ev(100, space, alice, jetstream.OpCreate, a, msg("hello")),
		ev(101, space, alice, jetstream.OpCreate, b, msg("bye")),
		ev(102, space, alice, jetstream.OpCreate, gone, msg("oops")),
		ev(103, space, alice, jetstream.OpDelete, gone, nil),
	}, 103); err != nil {
		t.Fatal(err)
	}
	if _, err := ix.startCursor(ctx, "B"); err != nil {
		t.Fatal(err)
	}

	var changes []Change
	ix.cfg.OnChange = func(_ context.Context, cs []Change) { changes = append(changes, cs...) }
	// The new archive's backfill: the same messages, the tombstone, and one
	// the old archive never delivered.
	if err := ix.apply(ctx, []jetstream.Event{
		ev(1, space, alice, jetstream.OpCreate, a, msg("hello")),
		ev(2, space, alice, jetstream.OpCreate, b, msg("bye")),
		ev(3, space, alice, jetstream.OpCreate, gone, msg("oops")),
		ev(4, space, alice, jetstream.OpDelete, gone, nil),
		ev(5, space, alice, jetstream.OpCreate, missed, msg("sent while it was down")),
	}, 5); err != nil {
		t.Fatal(err)
	}
	// Replaying "gone" re-creates it for a moment (seq 3) before its delete
	// (seq 4): an update then a delete, never a create, so nothing pushes.
	var creates []string
	for _, c := range changes {
		if c.Op == "create" {
			creates = append(creates, c.URI)
		}
	}
	if len(creates) != 1 || creates[0] != space+"/"+alice+"/"+messageNSID+"/"+missed {
		t.Fatalf("creates = %v; want only the missed message (changes %+v)", creates, changes)
	}
	if r, ok := get(t, pool, alice, missed); !ok || r.text != "sent while it was down" || r.seq != 5 {
		t.Fatalf("missed message = %+v, %v", r, ok)
	}
	if r, _ := get(t, pool, alice, gone); !r.deleted {
		t.Fatalf("deleted message = %+v; want it deleted", r)
	}

	// After the rebuild, an edit and a delete in the new archive apply.
	changes = nil
	if err := ix.apply(ctx, []jetstream.Event{
		ev(6, space, alice, jetstream.OpUpdate, a, msg("hello!")),
		ev(7, space, alice, jetstream.OpDelete, b, nil),
	}, 7); err != nil {
		t.Fatal(err)
	}
	if len(changes) != 2 || changes[0].Op != "update" || changes[1].Op != "delete" {
		t.Fatalf("changes = %+v; want update, delete", changes)
	}
	if r, _ := get(t, pool, alice, a); r.text != "hello!" || !r.edited {
		t.Fatalf("edited after rebuild = %+v", r)
	}
	if r, _ := get(t, pool, alice, b); !r.deleted {
		t.Fatalf("deleted after rebuild = %+v", r)
	}
	if n := count(t, pool); n != 4 {
		t.Fatalf("%d rows, want 4 (nothing doubled)", n)
	}
}

func TestWatchArchive(t *testing.T) {
	var id atomic.Value
	id.Store("A")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != statusPath {
			http.NotFound(w, r)
			return
		}
		if id.Load() == "down" {
			http.Error(w, "recovering", http.StatusServiceUnavailable)
			return
		}
		w.Write([]byte(`{"archiveId":"` + id.Load().(string) + `","phase":"steady"}`))
	}))
	defer srv.Close()
	ix := &Indexer{cfg: Config{SyncURL: srv.URL + "/"}}

	if got, err := ix.archiveID(context.Background()); err != nil || got != "A" {
		t.Fatalf("archiveID = %q, %v; want A", got, err)
	}

	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	done := make(chan struct{})
	go func() { ix.watchArchive(ctx, "A", 10*time.Millisecond, cancel); close(done) }()

	// A restart (unavailable, then the same archive) doesn't end the stream.
	id.Store("down")
	time.Sleep(50 * time.Millisecond)
	id.Store("A")
	time.Sleep(50 * time.Millisecond)
	if ctx.Err() != nil {
		t.Fatalf("stream ended on a restart: %v", context.Cause(ctx))
	}
	// A new archive does.
	id.Store("B")
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("watchArchive didn't notice the new archive")
	}
	if !errors.Is(context.Cause(ctx), errArchiveChanged) {
		t.Fatalf("cause = %v, want errArchiveChanged", context.Cause(ctx))
	}
}

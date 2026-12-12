package indexer

import (
	"context"
	"testing"
	"time"

	"github.com/bluesky-social/jetstream-spaces/jetstream"
	"github.com/jackc/pgx/v5/pgxpool"
)

// rev is a reaction event (ev is for messages).
func rev(seq uint64, sp, did string, op jetstream.Operation, rk string, rec map[string]any) jetstream.Event {
	e := ev(seq, sp, did, op, rk, rec)
	e.Commit.Collection = reactionNSID
	return e
}

func react(subject, emoji string) map[string]any {
	return map[string]any{
		"$type":     reactionNSID,
		"subject":   map[string]any{"uri": subject, "cid": "cid"},
		"emoji":     emoji,
		"createdAt": "2026-12-01T10:07:00.000Z",
	}
}

func msgURI(author, rk string) string { return space + "/" + author + "/" + messageNSID + "/" + rk }

type reactionRow struct {
	subject, emoji string
	deleted        bool
}

func getReaction(t *testing.T, pool *pgxpool.Pool, reactor, rk string) (reactionRow, bool) {
	t.Helper()
	var r reactionRow
	err := pool.QueryRow(context.Background(), `
		SELECT subject_uri, emoji, deleted_at IS NOT NULL FROM reactions WHERE uri = $1`,
		space+"/"+reactor+"/"+reactionNSID+"/"+rk).Scan(&r.subject, &r.emoji, &r.deleted)
	return r, err == nil
}

func TestReactions(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	m := rkey(5 * time.Minute)
	target := msgURI(alice, m)
	// Reaction keys: alice's 🎉, bob's 👍 (while a member), bob's late 😂
	// (after he was removed), one on a message we don't have, and two
	// invalid ones.
	a, b, late, unknown, other, two := rkey(6*time.Minute), rkey(10*time.Minute), rkey(2*time.Hour),
		rkey(7*time.Minute), rkey(8*time.Minute), rkey(9*time.Minute)
	stream := []jetstream.Event{
		ev(10, space, alice, jetstream.OpCreate, m, msg("hello")),
		rev(11, space, alice, jetstream.OpCreate, a, react(target, "🎉")),
		rev(12, space, bob, jetstream.OpCreate, b, react(target, "👍")),
		rev(13, space, bob, jetstream.OpCreate, late, react(target, "😂")),
		rev(14, space, alice, jetstream.OpCreate, unknown, react(msgURI(bob, rkey(20*time.Minute)), "🎉")),
		rev(15, space, alice, jetstream.OpCreate, other, react(stray+"/"+alice+"/"+messageNSID+"/"+m, "🎉")),
		rev(16, space, alice, jetstream.OpCreate, two, react(target, "🎉🎉")),
		rev(17, space, alice, jetstream.OpDelete, a, nil),
	}
	var changes []Change
	ix.cfg.OnChange = func(_ context.Context, cs []Change) { changes = append(changes, cs...) }
	if err := ix.apply(ctx, stream, 17); err != nil {
		t.Fatal(err)
	}
	// The message's create, then an update of it for each reaction stored or
	// removed (alice's, bob's, alice's take-back), all naming its author.
	if len(changes) != 4 || changes[0].Op != "create" {
		t.Fatalf("changes = %+v; want create then 3 updates", changes)
	}
	for _, c := range changes[1:] {
		if c.Op != "update" || c.URI != target || c.Author != alice || c.Space != space {
			t.Fatalf("reaction change = %+v; want an update of %s by alice", c, target)
		}
	}
	if r, ok := getReaction(t, pool, alice, a); !ok || !r.deleted || r.emoji != "🎉" {
		t.Fatalf("taken-back reaction = %+v, %v; want a tombstone", r, ok)
	}
	if r, ok := getReaction(t, pool, bob, b); !ok || r.deleted || r.subject != target || r.emoji != "👍" {
		t.Fatalf("bob's reaction = %+v, %v", r, ok)
	}
	if _, ok := getReaction(t, pool, bob, late); ok {
		t.Fatal("a reaction from outside a membership period was stored")
	}
	if _, ok := getReaction(t, pool, alice, unknown); !ok {
		t.Fatal("a reaction on a message we don't have yet should be kept")
	}
	for _, rk := range []string{other, two} {
		if _, ok := getReaction(t, pool, alice, rk); ok {
			t.Fatalf("invalid reaction %s was stored", rk)
		}
	}

	// A replay changes nothing, and can't bring the taken-back one back.
	changes = nil
	if err := ix.apply(ctx, stream, 17); err != nil {
		t.Fatal(err)
	}
	if len(changes) != 0 {
		t.Fatalf("replay changes = %+v; want none", changes)
	}
	if r, _ := getReaction(t, pool, alice, a); !r.deleted {
		t.Fatal("a replay brought a taken-back reaction back")
	}

	// A rebuild from seq 0 (a new sync archive) re-delivers the same records:
	// stored again at the new seqs, but no changes reported.
	if _, err := pool.Exec(ctx, `UPDATE messages SET seq = 0; UPDATE reactions SET seq = 0`); err != nil {
		t.Fatal(err)
	}
	if err := ix.apply(ctx, stream[:3], 3); err != nil {
		t.Fatal(err)
	}
	if len(changes) != 1 || changes[0].Op != "update" {
		// alice's 🎉 comes back in the rebuild until its delete is replayed
		t.Fatalf("rebuild changes = %+v; want only the re-created 🎉", changes)
	}
}

func TestReconcileReactions(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	m, missed, gone := rkey(5*time.Minute), rkey(6*time.Minute), rkey(7*time.Minute)
	target := msgURI(alice, m)
	if err := ix.apply(ctx, []jetstream.Event{
		ev(10, space, alice, jetstream.OpCreate, m, msg("hello")),
		rev(11, space, alice, jetstream.OpCreate, gone, react(target, "👍")),
	}, 20); err != nil {
		t.Fatal(err)
	}
	old := base.Add(time.Hour)
	ix.truth = &fakeTruth{
		ws: []writerRev{{author: alice, rev: tid(old.Add(time.Minute))}},
		ops: map[string][]recordOp{alice: {
			{collection: messageNSID, rev: tid(old), rkey: m, cid: "cid", value: msg("hello")},
			{collection: reactionNSID, rev: tid(old), rkey: missed, cid: "cid", value: react(target, "🎉")},
			{collection: reactionNSID, rev: tid(old), rkey: gone, cid: "cid", value: react(target, "👍")},
			{collection: reactionNSID, rev: tid(old.Add(time.Second)), rkey: gone},
		}},
		calls: map[string][]string{},
	}
	var changes []Change
	ix.cfg.OnChange = func(_ context.Context, cs []Change) { changes = append(changes, cs...) }
	ix.reconcileOnce(ctx, true)

	if len(changes) != 2 || changes[0].Op != "update" || changes[1].Op != "update" || changes[0].URI != target {
		t.Fatalf("changes = %+v; want two updates of the message", changes)
	}
	if r, ok := getReaction(t, pool, alice, missed); !ok || r.deleted || r.emoji != "🎉" {
		t.Fatalf("missed reaction = %+v, %v; want it repaired", r, ok)
	}
	if r, _ := getReaction(t, pool, alice, gone); !r.deleted {
		t.Fatalf("deleted reaction = %+v; want a tombstone", r)
	}
	if s := ix.ReconcileStats(); s.Repairs != 2 {
		t.Fatalf("stats = %+v; want 2 repairs", s)
	}
}

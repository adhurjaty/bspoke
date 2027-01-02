package account

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
)

const (
	space = "at:space/did:plc:group0000000000000000000/social.bspoke.group/main"
	alice = "did:plc:alice000000000000000000" // on our PDS, signed up with Apple
	bob   = "did:plc:bob00000000000000000000" // on our PDS
	carol = "did:plc:carol000000000000000000" // hosted elsewhere

	aliceViewer = "at://" + alice + "/social.bspoke.viewer/3aaa"
	bobViewer   = "at://" + bob + "/social.bspoke.viewer/3bbb"
)

type fakeGroups struct{ departed []string }

func (f *fakeGroups) Depart(_ context.Context, did string) error {
	f.departed = append(f.departed, did)
	return nil
}

type fakePDS struct {
	accounts map[string]bool
	failOnce bool
}

func (f *fakePDS) AccountExists(_ context.Context, did string) (bool, error) {
	return f.accounts[did], nil
}
func (f *fakePDS) DeleteAccount(_ context.Context, did string) error {
	if f.failOnce {
		f.failOnce = false
		return errors.New("injected failure")
	}
	delete(f.accounts, did)
	return nil
}

type fakeApple struct {
	calls []string
	err   error
}

func (f *fakeApple) Revoke(_ context.Context, code, subject string) error {
	f.calls = append(f.calls, code+"/"+subject)
	return f.err
}

func msgURI(author, rkey string) string {
	return space + "/" + author + "/social.bspoke.chat.message/" + rkey
}

func fixture(t *testing.T) (*Service, *fakePDS, *fakeApple, *[]string) {
	t.Helper()
	pool := dbtest.Open(t)
	ctx := context.Background()
	for _, q := range []string{
		`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status)
		 VALUES ('g1', '` + bob + `', 'k', 'G', 'did:plc:group0000000000000000000', '` + space + `', 'ready')`,
		`INSERT INTO group_members (group_id, did) VALUES ('g1', '` + alice + `'), ('g1', '` + bob + `'), ('g1', '` + carol + `')`,
		`INSERT INTO accounts (did) VALUES ('` + alice + `'), ('` + bob + `')`,
		`INSERT INTO identities (provider, subject, handle, did) VALUES ('apple', 'apple-sub', 'alice.test', '` + alice + `'),
		 ('google', 'google-sub', 'bob.test', '` + bob + `')`,
		`INSERT INTO push_tokens (token, did, platform) VALUES ('t-alice', '` + alice + `', 'ios'), ('t-bob', '` + bob + `', 'ios')`,
		`INSERT INTO blocks (blocker_did, subject_did) VALUES ('` + alice + `', '` + bob + `'), ('` + bob + `', '` + alice + `'), ('` + bob + `', '` + carol + `')`,
		`INSERT INTO reconcile_writers (space, author_did, rev) VALUES ('` + space + `', '` + alice + `', 'r'), ('` + space + `', '` + bob + `', 'r')`,
		// Viewers (M12): alice published one that bob installed and chose;
		// alice installed, chose and reported bob's.
		`INSERT INTO viewers (uri, author_did, latest_cid) VALUES ('` + aliceViewer + `', '` + alice + `', 'c1'), ('` + bobViewer + `', '` + bob + `', 'c2')`,
		`INSERT INTO viewer_versions (uri, cid, record, html) VALUES ('` + aliceViewer + `', 'c1', '{}', ''), ('` + bobViewer + `', 'c2', '{}', '')`,
		`INSERT INTO viewer_installs (did, uri, cid) VALUES ('` + bob + `', '` + aliceViewer + `', 'c1'), ('` + alice + `', '` + bobViewer + `', 'c2')`,
		`INSERT INTO viewer_choices (did, space, topic, viewer) VALUES ('` + bob + `', '` + space + `', 'general', '` + aliceViewer + `'),
		 ('` + alice + `', '` + space + `', 'general', '` + bobViewer + `')`,
		`INSERT INTO viewer_reports (reporter_did, uri, cid, reason) VALUES ('` + alice + `', '` + bobViewer + `', 'c2', 'spam')`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	for _, m := range [][2]string{{alice, "a1"}, {alice, "a2"}, {bob, "b1"}, {carol, "c1"}} {
		if _, err := pool.Exec(ctx, `
			INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, seq)
			VALUES ($1, $2, $3, $4, 'general', 'hi', now(), now(), 1)`, msgURI(m[0], m[1]), space, m[0], m[1]); err != nil {
			t.Fatal(err)
		}
	}
	// alice reacted twice to bob's message and once to carol's; bob and
	// carol reacted to alice's.
	for i, r := range [][3]string{{alice, "ra1", "b1"}, {alice, "ra2", "b1"}, {alice, "ra3", "c1"}, {bob, "rb1", "a1"}, {carol, "rc1", "a1"}} {
		subject := map[string]string{"b1": msgURI(bob, "b1"), "c1": msgURI(carol, "c1"), "a1": msgURI(alice, "a1")}[r[2]]
		if _, err := pool.Exec(ctx, `
			INSERT INTO reactions (uri, space, reactor_did, rkey, subject_uri, emoji, created_at, sent_at, seq)
			VALUES ($1, $2, $3, $4, $5, $6, now(), now(), 1)`,
			space+"/"+r[0]+"/social.bspoke.chat.reaction/"+r[1], space, r[0], r[1], subject, []string{"👍", "🎉", "😂", "👍", "👍"}[i]); err != nil {
			t.Fatal(err)
		}
	}
	// bob reported carol's message; alice reported bob's.
	if _, err := pool.Exec(ctx, `
		INSERT INTO reports (id, group_id, message_uri, reporter_did, reason) VALUES
		('r1', 'g1', $1, $2, 'spam'), ('r2', 'g1', $3, $4, 'spam')`, msgURI(carol, "c1"), bob, msgURI(bob, "b1"), alice); err != nil {
		t.Fatal(err)
	}
	p := &fakePDS{accounts: map[string]bool{alice: true, bob: true}}
	apple := &fakeApple{}
	var hidden []string
	s := &Service{DB: pool, Groups: &fakeGroups{}, PDS: p, Apple: apple,
		Hidden: func(_ context.Context, sp, uri string) { hidden = append(hidden, uri) }}
	return s, p, apple, &hidden
}

func count(t *testing.T, s *Service, q string, args ...any) int {
	t.Helper()
	var n int
	if err := s.DB.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// What's left of did in bspoke's tables (messages: live ones).
func remaining(t *testing.T, s *Service, did string) map[string]int {
	t.Helper()
	out := map[string]int{}
	for name, q := range map[string]string{
		"identities":    `SELECT count(*) FROM identities WHERE did = $1`,
		"accounts":      `SELECT count(*) FROM accounts WHERE did = $1`,
		"push_tokens":   `SELECT count(*) FROM push_tokens WHERE did = $1`,
		"blocks":        `SELECT count(*) FROM blocks WHERE blocker_did = $1 OR subject_did = $1`,
		"reports":       `SELECT count(*) FROM reports WHERE reporter_did = $1`,
		"members":       `SELECT count(*) FROM group_members WHERE did = $1`,
		"messages":      `SELECT count(*) FROM messages WHERE author_did = $1 AND deleted_at IS NULL`,
		"reactions":     `SELECT count(*) FROM reactions WHERE reactor_did = $1 AND deleted_at IS NULL`,
		"reconcile":     `SELECT count(*) FROM reconcile_writers WHERE author_did = $1`,
		"msgsWithText":  `SELECT count(*) FROM messages WHERE author_did = $1 AND text <> ''`,
		"viewers":       `SELECT count(*) FROM viewers WHERE author_did = $1`,
		"installs":      `SELECT count(*) FROM viewer_installs WHERE did = $1`,
		"choices":       `SELECT count(*) FROM viewer_choices WHERE did = $1`,
		"viewerReports": `SELECT count(*) FROM viewer_reports WHERE reporter_did = $1`,
	} {
		if n := count(t, s, q, did); n != 0 {
			out[name] = n
		}
	}
	return out
}

func TestDeleteAppleAccount(t *testing.T) {
	s, p, apple, hidden := fixture(t)
	var refreshed []string
	s.Refreshed = func(_ context.Context, sp, uri, author string) { refreshed = append(refreshed, uri+" by "+author) }
	res, err := s.Delete(context.Background(), alice, "fresh-code")
	if err != nil {
		t.Fatal(err)
	}
	if !res.Apple || !res.AppleRevoked || !slices.Equal(apple.calls, []string{"fresh-code/apple-sub"}) {
		t.Fatalf("result %+v, revoke calls %v", res, apple.calls)
	}
	if got := s.Groups.(*fakeGroups).departed; !slices.Equal(got, []string{alice}) {
		t.Fatalf("departed = %v", got)
	}
	if left := remaining(t, s, alice); len(left) != 0 {
		t.Fatalf("left of alice: %v", left)
	}
	if p.accounts[alice] {
		t.Fatal("PDS account not deleted")
	}
	slices.Sort(*hidden)
	if !slices.Equal(*hidden, []string{msgURI(alice, "a1"), msgURI(alice, "a2")}) {
		t.Fatalf("hidden = %v", *hidden)
	}
	// Her reactions went: each message they were on is refreshed once, with
	// its author (so the author's blockers are left out).
	slices.Sort(refreshed)
	if want := []string{msgURI(bob, "b1") + " by " + bob, msgURI(carol, "c1") + " by " + carol}; !slices.Equal(refreshed, want) {
		t.Fatalf("refreshed = %v, want %v", refreshed, want)
	}
	// Everyone else's things stay: bob's block of alice goes (it's about
	// her), his block of carol stays.
	if n := count(t, s, `SELECT count(*) FROM blocks`); n != 1 {
		t.Fatalf("blocks left = %d, want bob's of carol", n)
	}
	if n := count(t, s, `SELECT count(*) FROM messages WHERE deleted_at IS NULL`); n != 2 {
		t.Fatalf("live messages = %d, want bob's and carol's", n)
	}
	if n := count(t, s, `SELECT count(*) FROM reactions WHERE deleted_at IS NULL`); n != 2 {
		t.Fatalf("live reactions = %d, want bob's and carol's", n)
	}
	if left := remaining(t, s, bob); left["identities"] != 1 || left["push_tokens"] != 1 {
		t.Fatalf("bob's rows = %v", left)
	}
	// Her viewer went with its versions, bob's install of it and his choice
	// of it (his channel shows the default); his own viewer stays.
	if left := remaining(t, s, bob); left["viewers"] != 1 || left["installs"] != 0 || left["choices"] != 0 {
		t.Fatalf("bob's viewer rows = %v; want his viewer, and no install or choice of hers", left)
	}
	if n := count(t, s, `SELECT count(*) FROM viewer_versions`); n != 1 {
		t.Fatalf("viewer versions left = %d, want bob's", n)
	}
}

// Revoking is best effort: deletion goes ahead without a code or when
// Apple refuses.
func TestDeleteAppleRevokeFails(t *testing.T) {
	for name, tc := range map[string]struct {
		code string
		err  error
	}{"no code": {"", nil}, "refused": {"stale", errors.New("invalid_grant")}} {
		t.Run(name, func(t *testing.T) {
			s, p, apple, _ := fixture(t)
			apple.err = tc.err
			res, err := s.Delete(context.Background(), alice, tc.code)
			if err != nil {
				t.Fatal(err)
			}
			if !res.Apple || res.AppleRevoked {
				t.Fatalf("result = %+v; want Apple, not revoked", res)
			}
			if p.accounts[alice] || len(remaining(t, s, alice)) != 0 {
				t.Fatal("deletion didn't go ahead")
			}
		})
	}
}

func TestDeleteGoogleAccountRetry(t *testing.T) {
	s, p, apple, _ := fixture(t)
	p.failOnce = true
	if _, err := s.Delete(context.Background(), bob, ""); err == nil {
		t.Fatal("no error with the PDS deletion failing")
	}
	if !p.accounts[bob] {
		t.Fatal("the PDS account went despite the failure")
	}
	res, err := s.Delete(context.Background(), bob, "")
	if err != nil {
		t.Fatal(err)
	}
	if res.Apple || len(apple.calls) != 0 {
		t.Fatalf("a Google account went through Apple: %+v %v", res, apple.calls)
	}
	if p.accounts[bob] || len(remaining(t, s, bob)) != 0 {
		t.Fatalf("left of bob: %v", remaining(t, s, bob))
	}
	// alice's report of bob's (now deleted) message stays for the owner.
	if n := count(t, s, `SELECT count(*) FROM reports WHERE reporter_did = $1`, alice); n != 1 {
		t.Fatal("alice's report went")
	}
}

// An account hosted elsewhere: bspoke's rows go, its messages and
// membership history stay, and its PDS isn't touched.
func TestDeleteOtherHost(t *testing.T) {
	s, p, _, hidden := fixture(t)
	if _, err := s.Delete(context.Background(), carol, ""); err != nil {
		t.Fatal(err)
	}
	left := remaining(t, s, carol)
	if left["messages"] != 1 || left["reactions"] != 1 || left["members"] != 1 || left["blocks"] != 0 || len(*hidden) != 0 {
		t.Fatalf("left of carol = %v, hidden %v", left, *hidden)
	}
	if len(p.accounts) != 2 {
		t.Fatal("touched our PDS")
	}
}

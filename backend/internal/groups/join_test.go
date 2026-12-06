package groups

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/adhurjaty/bspoke/backend/internal/pds"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

func inviteCode(t *testing.T, s *Service, space string) string {
	t.Helper()
	link, err := s.InviteLink(context.Background(), owner, space, false)
	if err != nil {
		t.Fatal(err)
	}
	return code(t, link.Url)
}

func rows(t *testing.T, s *Service, q string, args ...any) int {
	t.Helper()
	var n int
	if err := s.DB.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestJoin(t *testing.T) {
	ctx, f := context.Background(), newFakePDS()
	s := newService(t, f)
	space := newGroup(t, s)
	c := inviteCode(t, s, space)

	g, err := s.Join(ctx, other, c)
	if err != nil {
		t.Fatal(err)
	}
	if g.Space != space || g.Name != "Hikers" {
		t.Fatalf("joined %+v", g)
	}
	if list, _ := s.List(ctx, other); len(list) != 1 || list[0].Space != space {
		t.Fatalf("getGroups for the new member: %+v", list)
	}
	want := []pds.Member{{DID: owner.String(), Read: true, Write: true}, {DID: other.String(), Read: true, Write: true}}
	if got := f.members[space]; len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("space members = %+v, want %+v", got, want)
	}
	rec, ok := f.records[space+"/"+memberNSID+"/"+other.String()].(*bspoke.GroupMember)
	if !ok || rec.Subject != other.String() || rec.InvitedBy == nil || *rec.InvitedBy != owner.String() {
		t.Fatalf("member record = %+v", rec)
	}
	if n := rows(t, s, `SELECT use_count FROM invites`); n != 1 {
		t.Fatalf("use_count = %d, want 1", n)
	}

	// Joining again changes nothing.
	calls := f.calls["PutMembers"]
	if _, err := s.Join(ctx, other, c); err != nil {
		t.Fatal(err)
	}
	if f.calls["PutMembers"] != calls || rows(t, s, `SELECT use_count FROM invites`) != 1 {
		t.Fatal("second join touched the PDS or counted a use")
	}
	// The owner using their own link is a no-op too.
	if _, err := s.Join(ctx, owner, c); err != nil {
		t.Fatal(err)
	}
}

func TestJoinInvalidCodes(t *testing.T) {
	ctx, s := context.Background(), newService(t, newFakePDS())
	space := newGroup(t, s)
	old := inviteCode(t, s, space)
	if _, err := s.InviteLink(ctx, owner, space, true); err != nil {
		t.Fatal(err)
	}
	for _, c := range []string{old, "AAAAAAAAAAAAAAAAAAAAAA", "", "junk"} {
		if _, err := s.Join(ctx, other, c); !errors.Is(err, ErrInvalidInvite) {
			t.Fatalf("join(%q): err = %v, want ErrInvalidInvite", c, err)
		}
	}
	if list, _ := s.List(ctx, other); len(list) != 0 {
		t.Fatalf("joined with an invalid code: %+v", list)
	}
}

func TestJoinRetryAfterFailure(t *testing.T) {
	ctx, f := context.Background(), newFakePDS()
	s := newService(t, f)
	space := newGroup(t, s)
	c := inviteCode(t, s, space)

	f.failOnce = "PutRecord"
	if _, err := s.Join(ctx, other, c); err == nil {
		t.Fatal("join succeeded despite the failure")
	}
	if list, _ := s.List(ctx, other); len(list) != 0 {
		t.Fatal("membership recorded before the member record was written")
	}
	if _, err := s.Join(ctx, other, c); err != nil {
		t.Fatalf("retry: %v", err)
	}
	if list, _ := s.List(ctx, other); len(list) != 1 {
		t.Fatal("retry didn't record the membership")
	}
	if n := len(f.members[space]); n != 2 {
		t.Fatalf("space has %d members after the retry, want 2", n)
	}
}

func TestJoinConcurrentSameCaller(t *testing.T) {
	ctx, s := context.Background(), newService(t, &lockedPDS{fakePDS: newFakePDS()})
	space := newGroup(t, s)
	c := inviteCode(t, s, space)
	var wg sync.WaitGroup
	for range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.Join(ctx, other, c); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if n := rows(t, s, `SELECT count(*) FROM group_members WHERE did = $1`, other.String()); n != 1 {
		t.Fatalf("%d membership rows, want 1", n)
	}
	if n := rows(t, s, `SELECT use_count FROM invites`); n != 1 {
		t.Fatalf("use_count = %d, want 1", n)
	}
}

func TestRejoinStartsNewPeriod(t *testing.T) {
	ctx, s := context.Background(), newService(t, newFakePDS())
	space := newGroup(t, s)
	c := inviteCode(t, s, space)
	if _, err := s.Join(ctx, other, c); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(ctx, `UPDATE group_members SET left_at = now() WHERE did = $1`, other.String()); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(ctx, other); len(list) != 0 {
		t.Fatal("a member who left still lists the group")
	}
	if _, err := s.Join(ctx, other, c); err != nil {
		t.Fatal(err)
	}
	if n := rows(t, s, `SELECT count(*) FROM group_members WHERE did = $1`, other.String()); n != 2 {
		t.Fatalf("%d membership periods, want 2", n)
	}
	if list, _ := s.List(ctx, other); len(list) != 1 {
		t.Fatal("rejoined member doesn't list the group")
	}
}

// lockedPDS makes the fake safe for concurrent tests.
type lockedPDS struct {
	mu sync.Mutex
	*fakePDS
}

func (l *lockedPDS) CreateAccount(ctx context.Context, h, e, p string) (*pds.Session, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.fakePDS.CreateAccount(ctx, h, e, p)
}

func (l *lockedPDS) CreateSession(ctx context.Context, id, p string) (*pds.Session, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.fakePDS.CreateSession(ctx, id, p)
}

func (l *lockedPDS) CreateSpace(ctx context.Context, sess *pds.Session, t, k string) (string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.fakePDS.CreateSpace(ctx, sess, t, k)
}

func (l *lockedPDS) PutRecord(ctx context.Context, sess *pds.Session, sp, c, k string, r any) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.fakePDS.PutRecord(ctx, sess, sp, c, k, r)
}

func (l *lockedPDS) PutMembers(ctx context.Context, sess *pds.Session, sp string, m []pds.Member) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.fakePDS.PutMembers(ctx, sess, sp, m)
}

func (l *lockedPDS) RemoveMembers(ctx context.Context, sess *pds.Session, sp string, d []string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.fakePDS.RemoveMembers(ctx, sess, sp, d)
}

func (l *lockedPDS) DeleteRecord(ctx context.Context, sess *pds.Session, sp, c, k string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.fakePDS.DeleteRecord(ctx, sess, sp, c, k)
}

// The indexer hears about a new space and a new member right away.
func TestSpaceChangedHints(t *testing.T) {
	ctx := context.Background()
	s := newService(t, newFakePDS())
	var hints []string
	s.SpaceChanged = func(space string) { hints = append(hints, space) }
	space := newGroup(t, s)
	if _, err := s.Join(ctx, other, inviteCode(t, s, space)); err != nil {
		t.Fatal(err)
	}
	if len(hints) != 2 || hints[0] != space || hints[1] != space {
		t.Fatalf("hints = %v, want the space on create and on join", hints)
	}
	got, err := s.Spaces(ctx)
	if err != nil || len(got) != 1 || got[0] != space {
		t.Fatalf("Spaces = %v, %v", got, err)
	}
}

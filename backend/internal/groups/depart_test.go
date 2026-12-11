package groups

import (
	"context"
	"slices"
	"strings"
	"testing"
)

// departFixture: owner's group with other and third (other joined first),
// owner's subgroup of it with only owner, a subgroup other made with owner
// and third, and a group only owner is in.
func departFixture(t *testing.T) (s *Service, f *fakePDS, shared, soloSub, otherSub, solo string) {
	t.Helper()
	ctx := context.Background()
	s, f, shared = groupWithMembers(t)
	sg, err := s.CreateSubgroup(ctx, owner, SubgroupInput{Parent: shared, Name: "Just me", ClientKey: "solo-sub-key"})
	if err != nil {
		t.Fatal(err)
	}
	og, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: shared, Name: "Carpool", Members: []string{owner.String(), third.String()}, ClientKey: "other-sub-key"})
	if err != nil {
		t.Fatal(err)
	}
	g, err := s.Create(ctx, owner, CreateInput{Name: "Alone", ClientKey: "solo-group-key"})
	if err != nil {
		t.Fatal(err)
	}
	return s, f, shared, sg.Space, og.Space, g.Space
}

func groupOwner(t *testing.T, s *Service, space string) string {
	t.Helper()
	var o string
	if err := s.DB.QueryRow(context.Background(), `SELECT owner_did FROM groups WHERE space_uri = $1`, space).Scan(&o); err != nil {
		t.Fatalf("owner of %s: %v", space, err)
	}
	return o
}

func checkDeparted(t *testing.T, s *Service, f *fakePDS, shared, soloSub, otherSub, solo string) {
	t.Helper()
	ctx := context.Background()
	if o := groupOwner(t, s, shared); o != other.String() {
		t.Fatalf("shared group's owner = %s; want other (joined earliest)", o)
	}
	if o := groupOwner(t, s, otherSub); o != other.String() {
		t.Fatalf("other's subgroup changed owner to %s", o)
	}
	for _, sp := range []string{soloSub, solo} {
		if n := rows(t, s, `SELECT count(*) FROM groups WHERE space_uri = $1`, sp); n != 0 {
			t.Fatalf("group %s with no members left still exists", sp)
		}
		if f.spaces[sp] {
			t.Fatalf("space %s still on the PDS", sp)
		}
	}
	soloAuthority := strings.Split(solo, "/")[1]
	if ok, _ := f.AccountExists(ctx, soloAuthority); ok {
		t.Fatal("the deleted group's account still exists")
	}
	rkey := soloSub[strings.LastIndex(soloSub, "/")+1:]
	if _, ok := f.records[shared+"/"+subgroupNSID+"/"+rkey]; ok {
		t.Fatal("the deleted subgroup is still listed in the parent's space")
	}
	if n := rows(t, s, `SELECT count(*) FROM group_members WHERE did = $1 AND left_at IS NULL`, owner.String()); n != 0 {
		t.Fatalf("owner still in %d groups", n)
	}
	for _, sp := range []string{shared, otherSub} {
		if slices.Contains(spaceMembers(f, sp), owner.String()) {
			t.Fatalf("owner still a member of space %s", sp)
		}
	}
	if got := spaceMembers(f, otherSub); !slices.Equal(got, []string{other.String(), third.String()}) {
		t.Fatalf("other's subgroup members = %v", got)
	}
}

func TestDepart(t *testing.T) {
	s, f, shared, soloSub, otherSub, solo := departFixture(t)
	if err := s.Depart(context.Background(), owner.String()); err != nil {
		t.Fatal(err)
	}
	checkDeparted(t, s, f, shared, soloSub, otherSub, solo)
	// Nothing left to do: a repeat is a no-op.
	if err := s.Depart(context.Background(), owner.String()); err != nil {
		t.Fatal(err)
	}
	// The new owner runs the group: owner-only calls work for them.
	if _, err := s.InviteLink(context.Background(), other, shared, false); err != nil {
		t.Fatalf("new owner's invite link: %v", err)
	}
}

func TestDepartRetry(t *testing.T) {
	for _, step := range []string{"DeleteSpace", "DeleteAccount", "RemoveMembers", "DeleteRecord"} {
		t.Run(step, func(t *testing.T) {
			s, f, shared, soloSub, otherSub, solo := departFixture(t)
			f.failOnce = step
			if err := s.Depart(context.Background(), owner.String()); err == nil {
				t.Fatalf("no error with %s failing", step)
			}
			if err := s.Depart(context.Background(), owner.String()); err != nil {
				t.Fatalf("retry: %v", err)
			}
			checkDeparted(t, s, f, shared, soloSub, otherSub, solo)
		})
	}
}

// A member who owns nothing just leaves.
func TestDepartMember(t *testing.T) {
	s, f, space := groupWithMembers(t)
	if err := s.Depart(context.Background(), third.String()); err != nil {
		t.Fatal(err)
	}
	if got := spaceMembers(f, space); !slices.Equal(got, []string{other.String(), owner.String()}) {
		t.Fatalf("members = %v", got)
	}
	if groupOwner(t, s, space) != owner.String() {
		t.Fatal("owner changed")
	}
}

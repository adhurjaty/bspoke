package groups

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/bluesky-social/indigo/atproto/syntax"

	"github.com/adhurjaty/bspoke/backend/internal/pds"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

func spaceMembers(f *fakePDS, space string) []string {
	var out []string
	for _, m := range f.members[space] {
		out = append(out, m.DID)
	}
	slices.Sort(out)
	return out
}

func find(groups []*bspoke.GroupDefs_GroupView, space string) *bspoke.GroupDefs_GroupView {
	for _, g := range groups {
		if g.Space == space {
			return g
		}
		if sg := find(g.Subgroups, space); sg != nil {
			return sg
		}
	}
	return nil
}

func TestCreateSubgroup(t *testing.T) {
	ctx := context.Background()
	s, f, parent := groupWithMembers(t) // owner, other, third
	var hints []string
	s.SpaceChanged = func(sp string) { hints = append(hints, sp) }

	sg, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "Carpool crew", Members: []string{third.String()}, ClientKey: "sub-key-01"})
	if err != nil {
		t.Fatal(err)
	}
	authority := strings.Split(parent, "/")[1]
	if !strings.HasPrefix(sg.Space, "at:space/"+authority+"/social.bspoke.group/") || sg.Space == parent || sg.Owner != other.String() ||
		sg.Parent == nil || *sg.Parent != parent || sg.ViewerIsMember == nil || !*sg.ViewerIsMember {
		t.Fatalf("subgroup = %+v; want its own space under the parent's account, owned by the creator", sg)
	}
	if got := spaceMembers(f, sg.Space); !slices.Equal(got, []string{other.String(), third.String()}) {
		t.Fatalf("space members = %v; want the creator and the chosen member only", got)
	}
	prof, _ := f.records[sg.Space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile)
	if prof == nil || prof.Parent == nil || *prof.Parent != parent || prof.Secret != nil {
		t.Fatalf("profile = %+v; want parent set", prof)
	}
	rkey := sg.Space[strings.LastIndex(sg.Space, "/")+1:]
	if l, _ := f.records[parent+"/"+subgroupNSID+"/"+rkey].(*bspoke.GroupSubgroup); l == nil || l.Space != sg.Space {
		t.Fatalf("parent listing = %+v; want a subgroup record in the parent's space", l)
	}
	if len(hints) != 1 || hints[0] != sg.Space {
		t.Fatalf("hints = %v", hints)
	}

	// Two levels in getGroups: the owner (not in it) sees it as not joined;
	// third is in it.
	ownerView, err := s.List(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	if len(ownerView) != 1 || len(ownerView[0].Subgroups) != 1 {
		t.Fatalf("owner's groups = %+v; want one group with one subgroup", ownerView)
	}
	if v := ownerView[0].Subgroups[0]; v.ViewerIsMember == nil || *v.ViewerIsMember || v.Topics != nil {
		t.Fatalf("owner's view of the subgroup = %+v; want viewerIsMember false, no topics", v)
	}
	thirdView, _ := s.List(ctx, third)
	if v := find(thirdView, sg.Space); v == nil || !*v.ViewerIsMember || len(v.Topics) == 0 {
		t.Fatalf("third's view = %+v; want a member with topics", v)
	}

	// The subgroup's own member list and access follow its membership.
	if _, err := s.Members(ctx, owner, sg.Space); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("parent owner reading subgroup members: err = %v, want ErrGroupNotFound", err)
	}
	if _, err := s.InviteLink(ctx, other, sg.Space, false); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("subgroup invite link: err = %v; subgroups have none", err)
	}
	// Topics work in a subgroup (its account is the parent's).
	if _, err := s.CreateTopic(ctx, third, sg.Space, "Rides"); err != nil {
		t.Fatalf("topic in subgroup: %v", err)
	}
}

func TestSecretSubgroup(t *testing.T) {
	ctx := context.Background()
	s, f, parent := groupWithMembers(t)
	sg, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "Surprise party", Members: []string{third.String()}, Secret: true, ClientKey: "sub-key-02"})
	if err != nil {
		t.Fatal(err)
	}
	for k := range f.records {
		if strings.HasPrefix(k, parent+"/"+subgroupNSID+"/") {
			t.Fatalf("secret subgroup listed in the parent space: %s", k)
		}
	}
	if prof := f.records[sg.Space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile); prof.Secret == nil || !*prof.Secret {
		t.Fatalf("profile = %+v; want secret", prof)
	}
	ownerView, _ := s.List(ctx, owner)
	if find(ownerView, sg.Space) != nil {
		t.Fatal("secret subgroup visible to a parent member who isn't in it")
	}
	thirdView, _ := s.List(ctx, third)
	if v := find(thirdView, sg.Space); v == nil || v.Secret == nil || !*v.Secret {
		t.Fatalf("third's view = %+v; want the secret subgroup", v)
	}
}

func TestCreateSubgroupRefusals(t *testing.T) {
	ctx := context.Background()
	s, _, parent := groupWithMembers(t)
	stranger := "did:plc:stranger00000000000000000"
	if _, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "x", Members: []string{stranger}, ClientKey: "sub-key-03"}); !errors.Is(err, ErrNotParentMember) {
		t.Fatalf("choosing a non-member: err = %v, want ErrNotParentMember", err)
	}
	if _, err := s.CreateSubgroup(ctx, syntax.DID(stranger), SubgroupInput{Parent: parent, Name: "x", ClientKey: "sub-key-04"}); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("non-member creating: err = %v, want ErrGroupNotFound", err)
	}
	sg, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "Level 2", ClientKey: "sub-key-05"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: sg.Space, Name: "Level 3", ClientKey: "sub-key-06"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("subgroup of a subgroup: err = %v, want ErrInvalid", err)
	}
	var n int
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM groups WHERE parent_id IS NOT NULL`).Scan(&n)
	if n != 1 {
		t.Fatalf("%d subgroups exist; refused requests must create none", n)
	}
}

func TestCreateSubgroupRetry(t *testing.T) {
	ctx := context.Background()
	s, f, parent := groupWithMembers(t)
	in := SubgroupInput{Parent: parent, Name: "Retry", Members: []string{third.String()}, ClientKey: "sub-key-07"}
	f.failOnce = "PutMembers"
	if _, err := s.CreateSubgroup(ctx, other, in); err == nil {
		t.Fatal("want the injected failure")
	}
	sg, err := s.CreateSubgroup(ctx, other, in)
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	var n int
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM groups WHERE parent_id IS NOT NULL AND status = 'ready'`).Scan(&n)
	if n != 1 || len(f.members[sg.Space]) != 2 {
		t.Fatalf("%d subgroups, members %v; want one finished subgroup", n, f.members[sg.Space])
	}
}

// Losing the parent group takes you out of its subgroups.
func TestRemovalCascadesToSubgroups(t *testing.T) {
	ctx := context.Background()
	s, f, parent := groupWithMembers(t)
	sg, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "Crew", Members: []string{third.String()}, ClientKey: "sub-key-08"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Remove(ctx, owner, parent, third); err != nil {
		t.Fatal(err)
	}
	if slices.ContainsFunc(f.members[sg.Space], func(m pds.Member) bool { return m.DID == third.String() }) {
		t.Fatal("removed member is still in the subgroup's space")
	}
	if _, ok := f.records[sg.Space+"/"+memberNSID+"/"+third.String()]; ok {
		t.Fatal("removed member's record is still in the subgroup")
	}
	if got, _ := s.List(ctx, third); len(got) != 0 {
		t.Fatalf("third still lists %+v", got)
	}
	if _, err := s.Members(ctx, other, sg.Space); err != nil {
		t.Fatalf("subgroup still works for its owner: %v", err)
	}
}

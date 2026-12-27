package groups

import (
	"context"
	"errors"
	"testing"

	"github.com/bluesky-social/indigo/atproto/syntax"

	"github.com/adhurjaty/bspoke/backend/internal/profiles"
)

const third = syntax.DID("did:plc:third000000000000000000")

type fakeHandles map[string]string

func (f fakeHandles) Handle(_ context.Context, did syntax.DID) string { return f[did.String()] }

// groupWithMembers makes owner's group and has other and third join it.
func groupWithMembers(t *testing.T) (*Service, *fakePDS, string) {
	t.Helper()
	ctx, f := context.Background(), newFakePDS()
	s := newService(t, f)
	space := newGroup(t, s)
	c := inviteCode(t, s, space)
	for _, d := range []syntax.DID{other, third} {
		if _, err := s.Join(ctx, d, c); err != nil {
			t.Fatal(err)
		}
	}
	return s, f, space
}

func TestMembers(t *testing.T) {
	ctx := context.Background()
	s, _, space := groupWithMembers(t)
	s.Handles = fakeHandles{owner.String(): "owner.test", other.String(): "other.test"}

	got, err := s.Members(ctx, other, space)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[0].Did != owner.String() || got[0].IsOwner == nil || !*got[0].IsOwner ||
		got[1].Did != other.String() || got[2].Did != third.String() {
		t.Fatalf("members = %+v, want owner, other, third", got)
	}
	if got[0].Handle == nil || *got[0].Handle != "owner.test" || got[2].Handle != nil {
		t.Fatalf("handles = %v, %v; want owner.test and none for an unverified handle", got[0].Handle, got[2].Handle)
	}
	if got[0].DisplayName != nil {
		t.Fatalf("display name = %q with no profiles", *got[0].DisplayName)
	}
	s.Profiles = &profiles.Service{DB: s.DB}
	if _, err := s.Profiles.Put(ctx, other.String(), "Otto"); err != nil {
		t.Fatal(err)
	}
	if got, err = s.Members(ctx, other, space); err != nil {
		t.Fatal(err)
	}
	if got[1].DisplayName == nil || *got[1].DisplayName != "Otto" || got[1].Handle == nil || got[0].DisplayName != nil {
		t.Fatalf("members = %+v; want other as Otto, with its handle, and no alias for the owner", got)
	}
	if _, err := s.Members(ctx, "did:plc:stranger00000000000000000", space); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("non-member: err = %v, want ErrGroupNotFound", err)
	}
}

func TestLeave(t *testing.T) {
	ctx := context.Background()
	s, f, space := groupWithMembers(t)

	if err := s.Leave(ctx, owner, space); !errors.Is(err, ErrOwnerCannotLeave) {
		t.Fatalf("owner leaving: err = %v, want ErrOwnerCannotLeave", err)
	}
	if err := s.Leave(ctx, other, space); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(ctx, other); len(list) != 0 {
		t.Fatal("left member still lists the group")
	}
	for _, m := range f.members[space] {
		if m.DID == other.String() {
			t.Fatal("left member is still in the space")
		}
	}
	if _, ok := f.records[space+"/"+memberNSID+"/"+other.String()]; ok {
		t.Fatal("left member's record is still there")
	}
	var removedBy *string
	if err := s.DB.QueryRow(ctx, `SELECT removed_by FROM group_members WHERE did = $1 AND left_at IS NOT NULL`, other.String()).Scan(&removedBy); err != nil || removedBy != nil {
		t.Fatalf("leaving should end the period with no remover: %v, %v", removedBy, err)
	}
	// A retry (the first answer was lost) succeeds without doing anything.
	calls := f.calls["RemoveMembers"]
	if err := s.Leave(ctx, other, space); err != nil || f.calls["RemoveMembers"] != calls {
		t.Fatalf("leaving twice: err = %v, PDS calls %d -> %d; want nil and none", err, calls, f.calls["RemoveMembers"])
	}
	// Someone who was never in it still gets GroupNotFound.
	if err := s.Leave(ctx, "did:plc:stranger00000000000000000", space); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("stranger leaving: err = %v, want ErrGroupNotFound", err)
	}
	// They can come back with a current link.
	if _, err := s.Join(ctx, other, inviteCode(t, s, space)); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(ctx, other); len(list) != 1 {
		t.Fatal("rejoin after leaving failed")
	}
}

func TestRemove(t *testing.T) {
	ctx := context.Background()
	s, f, space := groupWithMembers(t)

	if err := s.Remove(ctx, other, space, third); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member removing: err = %v, want ErrNotOwner", err)
	}
	if err := s.Remove(ctx, owner, space, owner); !errors.Is(err, ErrOwnerCannotLeave) {
		t.Fatalf("owner removing self: err = %v, want ErrOwnerCannotLeave", err)
	}
	if err := s.Remove(ctx, owner, space, "did:plc:stranger00000000000000000"); !errors.Is(err, ErrMemberNotFound) {
		t.Fatalf("removing a non-member: err = %v, want ErrMemberNotFound", err)
	}

	f.failOnce = "DeleteRecord"
	if err := s.Remove(ctx, owner, space, third); err == nil {
		t.Fatal("remove succeeded despite the failure")
	}
	if list, _ := s.List(ctx, third); len(list) != 1 {
		t.Fatal("membership ended before the PDS steps finished")
	}
	if err := s.Remove(ctx, owner, space, third); err != nil {
		t.Fatalf("retry: %v", err)
	}
	if list, _ := s.List(ctx, third); len(list) != 0 {
		t.Fatal("removed member still lists the group")
	}
	if len(f.members[space]) != 2 {
		t.Fatalf("space members after removal = %+v", f.members[space])
	}
	var removedBy string
	if err := s.DB.QueryRow(ctx, `SELECT removed_by FROM group_members WHERE did = $1 AND left_at IS NOT NULL`, third.String()).Scan(&removedBy); err != nil || removedBy != owner.String() {
		t.Fatalf("removed_by = %q, %v; want the owner", removedBy, err)
	}
	if got, _ := s.Members(ctx, owner, space); len(got) != 2 {
		t.Fatalf("members after removal = %d, want 2", len(got))
	}
	// Removing them again (a retry) succeeds without doing anything.
	calls := f.calls["RemoveMembers"]
	if err := s.Remove(ctx, owner, space, third); err != nil || f.calls["RemoveMembers"] != calls {
		t.Fatalf("removing twice: err = %v, PDS calls %d -> %d", err, calls, f.calls["RemoveMembers"])
	}
}

// A moderator removes a member from a group they aren't in.
func TestModeratorRemoves(t *testing.T) {
	ctx := context.Background()
	s, _, space := groupWithMembers(t)
	mod := syntax.DID("did:plc:moderator0000000000000000")
	if err := s.Remove(ctx, mod, space, third); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("stranger removing: err = %v, want ErrGroupNotFound", err)
	}
	s.Moderators = []string{mod.String()}
	if err := s.Remove(ctx, mod, space, owner); !errors.Is(err, ErrOwnerCannotLeave) {
		t.Fatalf("moderator removing the owner: err = %v, want ErrOwnerCannotLeave", err)
	}
	if err := s.Remove(ctx, mod, space+"x", third); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("no such group: err = %v", err)
	}
	if err := s.Remove(ctx, mod, space, third); err != nil {
		t.Fatal(err)
	}
	var removedBy string
	if err := s.DB.QueryRow(ctx, `SELECT removed_by FROM group_members WHERE did = $1 AND left_at IS NOT NULL`, third.String()).Scan(&removedBy); err != nil || removedBy != mod.String() {
		t.Fatalf("removed_by = %q, %v; want the moderator", removedBy, err)
	}
}

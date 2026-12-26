package groups

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

func TestUpdate(t *testing.T) {
	ctx := context.Background()
	s, f, space := groupWithMembers(t) // owner, other, third

	g, err := s.Update(ctx, owner, space, "  Trail crew ", "  dawn starts ")
	if err != nil {
		t.Fatal(err)
	}
	if g.Name != "Trail crew" || g.Description == nil || *g.Description != "dawn starts" || g.MemberCount == nil || *g.MemberCount != 3 {
		t.Fatalf("view = %+v; want the new name, description and 3 members", g)
	}
	prof, _ := f.records[space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile)
	if prof == nil || prof.Name != "Trail crew" || prof.Description == nil || *prof.Description != "dawn starts" || prof.Parent != nil {
		t.Fatalf("profile = %+v; want it rewritten", prof)
	}
	list, err := s.List(ctx, other)
	if err != nil || len(list) != 1 || list[0].Name != "Trail crew" || list[0].MemberCount == nil || *list[0].MemberCount != 3 {
		t.Fatalf("list = %+v, %v; want the new name and 3 members", list, err)
	}

	if j, err := s.Join(ctx, third, inviteCode(t, s, space)); err != nil || j.MemberCount == nil || *j.MemberCount != 3 {
		t.Fatalf("joinGroup as a member = %+v, %v; want memberCount 3", j, err)
	}

	// Leaving the description out clears it.
	if g, err = s.Update(ctx, owner, space, "Trail crew", ""); err != nil || g.Description != nil {
		t.Fatalf("clear: %+v, %v; want no description", g, err)
	}
	if prof, _ := f.records[space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile); prof.Description != nil {
		t.Fatalf("profile description = %q; want none", *prof.Description)
	}

	if _, err := s.Update(ctx, other, space, "Mine now", ""); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member: err = %v, want ErrNotOwner", err)
	}
	if _, err := s.Update(ctx, "did:plc:stranger00000000000000000", space, "Mine now", ""); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("stranger: err = %v, want ErrGroupNotFound", err)
	}
	for _, name := range []string{"   ", strings.Repeat("x", 65)} {
		if _, err := s.Update(ctx, owner, space, name, ""); !errors.Is(err, ErrInvalid) {
			t.Fatalf("name %q: err = %v, want ErrInvalid", name, err)
		}
	}
	if _, err := s.Update(ctx, owner, space, "Trail crew", strings.Repeat("x", 301)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("long description: err = %v, want ErrInvalid", err)
	}

	// A failed write leaves the row alone; the retry finishes.
	f.failOnce = "PutRecord"
	if _, err := s.Update(ctx, owner, space, "Night owls", ""); err == nil {
		t.Fatal("want the injected failure")
	}
	if list, _ := s.List(ctx, owner); list[0].Name != "Trail crew" {
		t.Fatalf("name after a failed update = %q; want it unchanged", list[0].Name)
	}
	if g, err := s.Update(ctx, owner, space, "Night owls", ""); err != nil || g.Name != "Night owls" {
		t.Fatalf("retry = %+v, %v", g, err)
	}
}

func TestUpdateSubgroup(t *testing.T) {
	ctx := context.Background()
	s, f, parent := groupWithMembers(t)
	sg, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "Carpool", Members: []string{third.String()}, ClientKey: "sub-key-01"})
	if err != nil {
		t.Fatal(err)
	}
	if sg.MemberCount == nil || *sg.MemberCount != 2 {
		t.Fatalf("new subgroup memberCount = %v; want 2", sg.MemberCount)
	}
	secret, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "Surprise", Secret: true, ClientKey: "sub-key-02"})
	if err != nil {
		t.Fatal(err)
	}

	// The parent's owner doesn't own the subgroup.
	if _, err := s.Update(ctx, owner, sg.Space, "Taken", ""); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("parent owner, not a member: err = %v, want ErrGroupNotFound", err)
	}
	if _, err := s.Update(ctx, third, sg.Space, "Taken", ""); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member: err = %v, want ErrNotOwner", err)
	}

	g, err := s.Update(ctx, other, sg.Space, "Rideshare", "")
	if err != nil {
		t.Fatal(err)
	}
	if g.Parent == nil || *g.Parent != parent || g.ViewerIsMember == nil || !*g.ViewerIsMember || *g.MemberCount != 2 {
		t.Fatalf("view = %+v; want the parent, membership and 2 members", g)
	}
	prof, _ := f.records[sg.Space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile)
	if prof == nil || prof.Name != "Rideshare" || prof.Parent == nil || *prof.Parent != parent || prof.Secret != nil {
		t.Fatalf("profile = %+v; want the new name and parent kept", prof)
	}
	rkey := sg.Space[strings.LastIndex(sg.Space, "/")+1:]
	if l, _ := f.records[parent+"/"+subgroupNSID+"/"+rkey].(*bspoke.GroupSubgroup); l == nil || l.Name != "Rideshare" || l.Space != sg.Space {
		t.Fatalf("listing = %+v; want the new name", l)
	}

	if _, err := s.Update(ctx, other, secret.Space, "Party", ""); err != nil {
		t.Fatal(err)
	}
	prof, _ = f.records[secret.Space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile)
	if prof.Secret == nil || !*prof.Secret || prof.Name != "Party" {
		t.Fatalf("secret profile = %+v; want it still secret", prof)
	}
	srkey := secret.Space[strings.LastIndex(secret.Space, "/")+1:]
	if _, listed := f.records[parent+"/"+subgroupNSID+"/"+srkey]; listed {
		t.Fatal("a secret subgroup got listed in its parent")
	}
}

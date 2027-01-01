package viewerchoices

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
)

const (
	alice = "did:plc:alice0000000000000000000"
	bob   = "did:plc:bob000000000000000000000"
	space = "at:space/did:plc:group000000000000000000/social.bspoke.group/main"
	other = "at:space/did:plc:group111111111111111111/social.bspoke.group/main"
)

func TestPutListAndClear(t *testing.T) {
	ctx := context.Background()
	s := &Service{DB: dbtest.Open(t)}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.Put(ctx, alice, space, "general", "newest-first"))
	must(s.Put(ctx, alice, space, "carpools", "classic"))
	must(s.Put(ctx, alice, space, "general", "default")) // changed, not added
	must(s.Put(ctx, bob, other, "general", "classic"))
	got, err := s.List(ctx, alice)
	must(err)
	if len(got) != 2 || got[0].Topic != "general" || got[0].Viewer != "default" || got[1].Viewer != "classic" {
		t.Fatalf("List(alice) = %+v; want general=default (newest change first), carpools=classic", got)
	}
	must(s.Put(ctx, alice, space, "general", "")) // cleared
	got, _ = s.List(ctx, alice)
	if len(got) != 1 || got[0].Topic != "carpools" {
		t.Fatalf("after clearing, List(alice) = %+v", got)
	}
	if b, _ := s.List(ctx, bob); len(b) != 1 || b[0].Space != other {
		t.Fatalf("bob's choices = %+v; his own only", b)
	}
	must(s.Put(ctx, alice, space, "nothing-here", "")) // clearing none is fine
}

func TestInvalid(t *testing.T) {
	ctx := context.Background()
	s := &Service{DB: dbtest.Open(t)}
	for _, c := range []struct {
		space, topic, viewer string
		want                 error
	}{
		{"not a space", "general", "default", ErrInvalid},
		{"at://did:plc:x/app.bsky.feed.post/1", "general", "default", ErrInvalid},
		{space, "", "default", ErrInvalid},
		{space, strings.Repeat("t", 65), "default", ErrInvalid},
		{space, "general", "Default", ErrViewer},
		{space, "general", "-lead", ErrViewer},
		{space, "general", "has space", ErrViewer},
		{space, "general", strings.Repeat("v", 129), ErrViewer},
	} {
		if err := s.Put(ctx, alice, c.space, c.topic, c.viewer); !errors.Is(err, c.want) {
			t.Errorf("Put(%q, %q, %q) = %v; want %v", c.space, c.topic, c.viewer, err, c.want)
		}
	}
}

func TestLimit(t *testing.T) {
	ctx := context.Background()
	s := &Service{DB: dbtest.Open(t)}
	if _, err := s.DB.Exec(ctx, `INSERT INTO viewer_choices (did, space, topic, viewer)
		SELECT $1, $2, 't' || g, 'classic' FROM generate_series(1, $3) g`, alice, space, MaxChoices); err != nil {
		t.Fatal(err)
	}
	if err := s.Put(ctx, alice, space, "one-more", "classic"); !errors.Is(err, ErrTooMany) {
		t.Fatalf("past the limit: %v; want ErrTooMany", err)
	}
	if err := s.Put(ctx, alice, space, "t1", "default"); err != nil {
		t.Fatalf("changing one kept at the limit: %v", err)
	}
	if err := s.Put(ctx, alice, space, "t2", ""); err != nil {
		t.Fatal(err)
	}
	if err := s.Put(ctx, alice, space, "one-more", "classic"); err != nil {
		t.Fatalf("after clearing one: %v", err)
	}
	if err := s.Put(ctx, bob, space, "general", "classic"); err != nil {
		t.Fatalf("another account isn't limited by alice's: %v", err)
	}
}

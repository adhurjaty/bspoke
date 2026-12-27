package profiles

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
)

func TestNormalize(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"  Anil  ", "Anil"},
		{"", ""},
		{"   ", ""},
		{"Zoë 🌱", "Zoë 🌱"},
		{"👩‍👩‍👧 family", "👩‍👩‍👧 family"}, // zero-width joiners in an emoji
		{"❤️", "❤️"}, // variation selector
		{strings.Repeat("👍", 64), strings.Repeat("👍", 64)},
	} {
		got, err := Normalize(c.in)
		if err != nil || got != c.want {
			t.Errorf("Normalize(%q) = %q, %v; want %q", c.in, got, err, c.want)
		}
	}
	for _, in := range []string{
		strings.Repeat("a", 65),
		strings.Repeat("👍", 65),
		"two\nlines",
		"tab\there",
		"line sep",
		"evil‮exe.jpg", // right-to-left override
		"in​visible",   // zero-width space
	} {
		if _, err := Normalize(in); !errors.Is(err, ErrInvalid) {
			t.Errorf("Normalize(%q): err = %v, want ErrInvalid", in, err)
		}
	}
}

func TestPutGetAndClear(t *testing.T) {
	ctx := context.Background()
	s := &Service{DB: dbtest.Open(t)}
	const a, b = "did:plc:alice0000000000000000000", "did:plc:bob000000000000000000000"
	if got, err := s.Put(ctx, a, "  Alice  "); err != nil || got != "Alice" {
		t.Fatalf("Put = %q, %v", got, err)
	}
	if got, err := s.Put(ctx, a, "Al"); err != nil || got != "Al" {
		t.Fatalf("second Put = %q, %v", got, err)
	}
	if got, err := s.Get(ctx, a); err != nil || got != "Al" {
		t.Fatalf("Get = %q, %v; want Al", got, err)
	}
	if _, err := s.Put(ctx, b, "a\nb"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad Put: err = %v", err)
	}
	names, err := s.Names(ctx, []string{a, b})
	if err != nil || len(names) != 1 || names[a] != "Al" {
		t.Fatalf("Names = %v, %v; want only alice", names, err)
	}
	if got, err := s.Put(ctx, a, " "); err != nil || got != "" {
		t.Fatalf("clearing Put = %q, %v", got, err)
	}
	if got := s.Name(ctx, a); got != "" {
		t.Fatalf("after clearing, Name = %q", got)
	}
	var nilSvc *Service
	if n, err := nilSvc.Names(ctx, []string{a}); err != nil || len(n) != 0 || nilSvc.Name(ctx, a) != "" {
		t.Fatal("a nil Service should name no one")
	}
}

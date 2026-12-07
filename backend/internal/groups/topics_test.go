package groups

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

func TestSlug(t *testing.T) {
	for name, want := range map[string]string{
		"Carpools":              "carpools",
		"  Trail plans! ":       "trail-plans",
		"Café & Crêpes":         "cafe-crepes",
		"2027 trip -- Utah":     "2027-trip-utah",
		strings.Repeat("a", 70): strings.Repeat("a", 64),
	} {
		if got := Slug(name); got != want {
			t.Errorf("Slug(%q) = %q, want %q", name, got, want)
		}
	}
	// Names with no Latin letters or digits get a slug from their hash: the
	// same each time (so a retry finds the topic), different per name.
	a, b := Slug("🎉🎉"), Slug("ハイキング")
	if !strings.HasPrefix(a, "t-") || a != Slug("🎉🎉") || a == b || len(a) > 64 {
		t.Errorf("hash slugs: %q, %q", a, b)
	}
}

func TestCreateTopic(t *testing.T) {
	ctx := context.Background()
	s, f, space := groupWithMembers(t) // owner, other, third

	got, err := s.CreateTopic(ctx, other, space, " Carpools ")
	if err != nil {
		t.Fatal(err)
	}
	if got.Slug != "carpools" || got.Name != "Carpools" || !got.Pinned {
		t.Fatalf("topic = %+v", got)
	}
	rec, ok := f.records[space+"/"+topicNSID+"/carpools"].(*bspoke.GroupTopic)
	if !ok || rec.Name != "Carpools" || rec.Position != 0 {
		t.Fatalf("topic record = %+v; want the group account's record keyed by slug", f.records[space+"/"+topicNSID+"/carpools"])
	}
	puts := f.calls["PutRecord"]
	if again, err := s.CreateTopic(ctx, owner, space, "carpools"); err != nil || again.Name != "Carpools" || f.calls["PutRecord"] != puts {
		t.Fatalf("re-pinning = %+v, %v (%d new writes); want the existing topic, no write", again, err, f.calls["PutRecord"]-puts)
	}
	if g, err := s.CreateTopic(ctx, owner, space, "General"); err != nil || g.Slug != "general" || f.calls["PutRecord"] != puts {
		t.Fatalf("general = %+v, %v; want it as is, no record", g, err)
	}
	if _, err := s.CreateTopic(ctx, "did:plc:stranger00000000000000000", space, "x"); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("non-member: err = %v", err)
	}
	if _, err := s.CreateTopic(ctx, other, space, "   "); !errors.Is(err, ErrInvalid) {
		t.Fatalf("blank name: err = %v", err)
	}
	if _, err := s.CreateTopic(ctx, other, space, strings.Repeat("x", 65)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("long name: err = %v", err)
	}
}

// The channel list: general, then pinned by position, then topics only
// seen in messages, most recently active first; deleted messages don't count.
func TestTopicsInGroupList(t *testing.T) {
	ctx := context.Background()
	s, _, space := groupWithMembers(t)
	for _, name := range []string{"Plans", "Carpools"} {
		if _, err := s.CreateTopic(ctx, owner, space, name); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	for i, m := range []struct {
		topic   string
		ago     time.Duration
		deleted bool
	}{
		{"gear", 3 * time.Hour, false},
		{"food", 1 * time.Hour, false},
		{"carpools", 2 * time.Hour, false},
		{"ghost", time.Minute, true}, // only deleted messages
	} {
		var del *time.Time
		if m.deleted {
			del = &now
		}
		uri := space + "/" + string(other) + "/social.bspoke.chat.message/m" + string(rune('a'+i))
		if _, err := s.DB.Exec(ctx, `
			INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, deleted_at, seq)
			VALUES ($1, $2, $3, 'r', $4, 'x', $5, $5, $6, $7)`, uri, space, other, m.topic, now.Add(-m.ago), del, i+1); err != nil {
			t.Fatal(err)
		}
	}
	groups, err := s.List(ctx, third)
	if err != nil || len(groups) != 1 {
		t.Fatalf("List = %v, %v", groups, err)
	}
	var slugs []string
	for _, tp := range groups[0].Topics {
		slugs = append(slugs, tp.Slug)
	}
	if got, want := strings.Join(slugs, ","), "general,plans,carpools,food,gear"; got != want {
		t.Fatalf("topics = %s, want %s", got, want)
	}
	carpools := groups[0].Topics[2]
	if carpools.Name != "Carpools" || !carpools.Pinned || carpools.LastMessageAt == nil {
		t.Fatalf("carpools = %+v; want its name, pinned, with a last message time", carpools)
	}
	if food := groups[0].Topics[3]; food.Pinned || food.Name != "food" {
		t.Fatalf("food = %+v; want unpinned, named by its slug", food)
	}
}

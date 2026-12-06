package groups

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/adhurjaty/bspoke/backend/internal/pds"
)

// TestCreateOnRealPDS creates a group on the compose stack's PDS. Set
// TEST_PDS_URL and TEST_PDS_ADMIN_PASSWORD (dev/go-test.sh does).
func TestCreateOnRealPDS(t *testing.T) {
	url, admin := os.Getenv("TEST_PDS_URL"), os.Getenv("TEST_PDS_ADMIN_PASSWORD")
	if url == "" || admin == "" {
		t.Skip("TEST_PDS_URL / TEST_PDS_ADMIN_PASSWORD not set")
	}
	ctx := context.Background()
	client := &pds.Client{URL: url, AdminPassword: admin}
	s := newService(t, client)
	s.Secret = []byte(fmt.Sprintf("integration-secret-%d-padding-padding", time.Now().UnixNano()))

	in := CreateInput{Name: "Integration group", ClientKey: fmt.Sprintf("it-%d", time.Now().UnixNano())}
	g, err := s.Create(ctx, owner, in)
	if err != nil {
		t.Fatal(err)
	}
	// A retry must succeed against the real PDS's "already exists" answers too.
	if _, err := s.DB.Exec(ctx, `UPDATE groups SET status = 'creating'`); err != nil {
		t.Fatal(err)
	}
	again, err := s.Create(ctx, owner, in)
	if err != nil || again.Space != g.Space {
		t.Fatalf("retry = %+v, %v", again, err)
	}
	t.Logf("created %s", g.Space)

	// A second account joins with the invite link and is in the space's member list.
	link, err := s.InviteLink(ctx, owner, g.Space, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Join(ctx, other, code(t, link.Url)); err != nil {
		t.Fatal(err)
	}
	var id, authority string
	if err := s.DB.QueryRow(ctx, `SELECT id, authority_did FROM groups WHERE space_uri = $1`, g.Space).Scan(&id, &authority); err != nil {
		t.Fatal(err)
	}
	sess, err := client.CreateSession(ctx, authority, s.password(id))
	if err != nil {
		t.Fatal(err)
	}
	members, err := client.ListMembers(ctx, sess, g.Space)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, m := range members {
		found[m.DID] = m.Read && m.Write
	}
	if !found[owner.String()] || !found[other.String()] || len(members) != 2 {
		t.Fatalf("space members after join = %+v, want owner and the new member with read and write", members)
	}

	// Removing them takes them out of the real space too, and retrying is harmless.
	for range 2 {
		if _, err := s.DB.Exec(ctx, `UPDATE group_members SET left_at = NULL WHERE did = $1`, other.String()); err != nil {
			t.Fatal(err)
		}
		if err := s.Remove(ctx, owner, g.Space, other); err != nil {
			t.Fatal(err)
		}
	}
	if members, err = client.ListMembers(ctx, sess, g.Space); err != nil {
		t.Fatal(err)
	}
	if len(members) != 1 || members[0].DID != owner.String() {
		t.Fatalf("space members after removal = %+v, want only the owner", members)
	}
}

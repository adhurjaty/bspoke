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
}

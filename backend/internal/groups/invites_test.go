package groups

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

func newGroup(t *testing.T, s *Service) string {
	t.Helper()
	g, err := s.Create(context.Background(), owner, CreateInput{Name: "Hikers", ClientKey: "client-key-1"})
	if err != nil {
		t.Fatal(err)
	}
	return g.Space
}

func code(t *testing.T, url string) string {
	t.Helper()
	c, ok := strings.CutPrefix(url, "https://bspoke.test/i/")
	if !ok || len(c) != 22 {
		t.Fatalf("invite url %q: want https://bspoke.test/i/ + 22-character code", url)
	}
	return c
}

func TestInviteLinkStableUntilReset(t *testing.T) {
	ctx, s := context.Background(), newService(t, newFakePDS())
	space := newGroup(t, s)

	first, err := s.InviteLink(ctx, owner, space, false)
	if err != nil {
		t.Fatal(err)
	}
	again, err := s.InviteLink(ctx, owner, space, false)
	if err != nil {
		t.Fatal(err)
	}
	if again.Url != first.Url || again.CreatedAt != first.CreatedAt {
		t.Fatalf("second get returned %+v, want the same link %+v", again, first)
	}
	old := code(t, first.Url)
	if g, err := s.resolveInvite(ctx, old); err != nil || g.space == nil || *g.space != space {
		t.Fatalf("resolve current code: %v, %v", g, err)
	}

	reset, err := s.InviteLink(ctx, owner, space, true)
	if err != nil {
		t.Fatal(err)
	}
	if reset.Url == first.Url {
		t.Fatal("reset returned the old link")
	}
	if _, err := s.resolveInvite(ctx, old); !errors.Is(err, ErrInvalidInvite) {
		t.Fatalf("old code after reset: err = %v, want ErrInvalidInvite", err)
	}
	if _, err := s.resolveInvite(ctx, code(t, reset.Url)); err != nil {
		t.Fatalf("new code: %v", err)
	}
	if latest, _ := s.InviteLink(ctx, owner, space, false); latest.Url != reset.Url {
		t.Fatalf("get after reset = %s, want %s", latest.Url, reset.Url)
	}
	if _, err := s.resolveInvite(ctx, "AAAAAAAAAAAAAAAAAAAAAA"); !errors.Is(err, ErrInvalidInvite) {
		t.Fatalf("random code: err = %v, want ErrInvalidInvite", err)
	}
}

func TestInviteLinkOwnerOnly(t *testing.T) {
	ctx, s := context.Background(), newService(t, newFakePDS())
	space := newGroup(t, s)

	if _, err := s.InviteLink(ctx, other, space, false); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("non-member: err = %v, want ErrGroupNotFound", err)
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO group_members (group_id, did) SELECT id, $2 FROM groups WHERE space_uri = $1`, space, other.String()); err != nil {
		t.Fatal(err)
	}
	for _, reset := range []bool{false, true} {
		if _, err := s.InviteLink(ctx, other, space, reset); !errors.Is(err, ErrNotOwner) {
			t.Fatalf("member (reset=%v): err = %v, want ErrNotOwner", reset, err)
		}
	}
	if _, err := s.InviteLink(ctx, owner, "at:space/did:plc:nope/social.bspoke.group/main", false); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("unknown space: err = %v, want ErrGroupNotFound", err)
	}
}

func TestInviteLinkConcurrentGets(t *testing.T) {
	ctx, s := context.Background(), newService(t, newFakePDS())
	space := newGroup(t, s)

	urls := make([]string, 8)
	var wg sync.WaitGroup
	for i := range urls {
		wg.Add(1)
		go func() {
			defer wg.Done()
			link, err := s.InviteLink(ctx, owner, space, false)
			if err != nil {
				t.Error(err)
				return
			}
			urls[i] = link.Url
		}()
	}
	wg.Wait()
	for _, u := range urls[1:] {
		if u != urls[0] {
			t.Fatalf("concurrent first gets returned different links: %v", urls)
		}
	}
}

func TestInvitePreview(t *testing.T) {
	ctx, s := context.Background(), newService(t, newFakePDS())
	space := newGroup(t, s)
	link, err := s.InviteLink(ctx, owner, space, false)
	if err != nil {
		t.Fatal(err)
	}
	if name, err := s.InvitePreview(ctx, code(t, link.Url)); err != nil || name != "Hikers" {
		t.Fatalf("preview = %q, %v; want Hikers", name, err)
	}
	if _, err := s.InviteLink(ctx, owner, space, true); err != nil {
		t.Fatal(err)
	}
	for _, c := range []string{code(t, link.Url), "AAAAAAAAAAAAAAAAAAAAAA", "", "short", "not base64 at all!!!!!", strings.Repeat("A", 64)} {
		if _, err := s.InvitePreview(ctx, c); !errors.Is(err, ErrInvalidInvite) {
			t.Fatalf("preview(%q): err = %v, want ErrInvalidInvite", c, err)
		}
	}
}

func TestInvitePreviewHTTP(t *testing.T) {
	ctx, s := context.Background(), newService(t, newFakePDS())
	s.WebOrigins = []string{"https://bspoke.test"}
	space := newGroup(t, s)
	link, err := s.InviteLink(ctx, owner, space, false)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	none := func(string, string, http.Handler) {}
	s.Register(none, func(method, nsid string, h http.Handler) { mux.Handle(method+" /xrpc/"+nsid, h) })

	get := func(c, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/xrpc/social.bspoke.group.getInvitePreview?code="+url.QueryEscape(c), nil)
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	w := get(code(t, link.Url), "https://bspoke.test")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"name":"Hikers"`) {
		t.Fatalf("valid code: %d %s", w.Code, w.Body)
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "https://bspoke.test" {
		t.Fatalf("allow-origin = %q", got)
	}
	if w := get(code(t, link.Url), "https://evil.test"); w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("allow-origin set for an unknown origin")
	}
	if w := get("AAAAAAAAAAAAAAAAAAAAAA", ""); w.Code != 404 || !strings.Contains(w.Body.String(), "InvalidInvite") {
		t.Fatalf("unknown code: %d %s", w.Code, w.Body)
	}
}

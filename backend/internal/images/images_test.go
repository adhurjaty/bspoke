package images

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/ipfs/go-cid"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
	"github.com/adhurjaty/bspoke/backend/internal/indexer"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
)

const (
	space  = "at:space/did:plc:group0000000000000000000/social.bspoke.group/main"
	alice  = "did:plc:alice0000000000000000000" // member, the author
	bob    = "did:plc:bob000000000000000000000" // left the group
	carol  = "did:plc:carol0000000000000000000" // never a member
	mod    = "did:plc:moder0000000000000000000" // a moderator, not a member
	gifCID = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy"
	svgCID = "bafkreidg56eo7zynf6ihz4xb627vwoqf5idnevkmwp7sxc4tijg6xngbu4"
	other  = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku"
)

func msgURI(rk string) string { return space + "/" + alice + "/social.bspoke.chat.message/" + rk }

// fakeBlobs serves gifBytes for gifCID in alice's repo, or fails as set.
type fakeBlobs struct {
	err   error
	calls int
}

var gifBytes = []byte("GIF89a fake image bytes")

func (f *fakeBlobs) Blob(_ context.Context, sp string, author syntax.DID, c cid.Cid) (io.ReadCloser, error) {
	f.calls++
	if f.err != nil {
		return nil, f.err
	}
	if sp != space || author.String() != alice || c.String() != gifCID {
		return nil, indexer.ErrBlobNotFound
	}
	return io.NopCloser(bytes.NewReader(gifBytes)), nil
}

// tokenIsDID is a validator whose token is the caller's DID.
type tokenIsDID struct{}

func (tokenIsDID) Validate(_ context.Context, token string, _ *syntax.NSID) (syntax.DID, error) {
	return syntax.ParseDID(token)
}

func fixture(t *testing.T) (*Service, *fakeBlobs, http.Handler) {
	t.Helper()
	pool := dbtest.Open(t)
	ctx := context.Background()
	images := `[{"cid":"` + gifCID + `","mimeType":"image/gif","size":23},{"cid":"` + svgCID + `","mimeType":"image/svg+xml","size":40}]`
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status)
		  VALUES ('g1', $1, 'key-00001', 'G', 'did:plc:group0000000000000000000', $2, 'ready')`, []any{alice, space}},
		{`INSERT INTO group_members (group_id, did, joined_at) VALUES ('g1', $1, '2026-12-01')`, []any{alice}},
		{`INSERT INTO group_members (group_id, did, joined_at, left_at) VALUES ('g1', $1, '2026-12-01', '2026-12-02')`, []any{bob}},
		{`INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, seq, images)
		  VALUES ($1, $2, $3, 'm1', 'general', '', now(), now(), 1, $4)`, []any{msgURI("m1"), space, alice, images}},
		{`INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, seq, images, taken_down_at)
		  VALUES ($1, $2, $3, 'm2', 'general', '', now(), now(), 2, $4, now())`, []any{msgURI("m2"), space, alice, images}},
		{`INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, seq, deleted_at)
		  VALUES ($1, $2, $3, 'm3', 'general', '', now(), now(), 3, now())`, []any{msgURI("m3"), space, alice}},
	} {
		if _, err := pool.Exec(ctx, q.sql, q.args...); err != nil {
			t.Fatal(err)
		}
	}
	blobs := &fakeBlobs{}
	s := &Service{DB: pool, Blobs: blobs, Moderators: []string{mod}}
	mux := http.NewServeMux()
	s.Register(func(method, nsid string, h http.Handler) {
		mux.Handle(method+" /xrpc/"+nsid, serviceauth.Middleware(tokenIsDID{}, nil)(h))
	})
	return s, blobs, mux
}

func get(h http.Handler, caller, message, c string) *httptest.ResponseRecorder {
	q := url.Values{"message": {message}, "cid": {c}}
	r := httptest.NewRequest(http.MethodGet, "/xrpc/social.bspoke.chat.getImage?"+q.Encode(), nil)
	if caller != "" {
		r.Header.Set("Authorization", "Bearer "+caller)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestMemberAndModeratorGetTheImage(t *testing.T) {
	_, _, h := fixture(t)
	for _, caller := range []string{alice, mod} {
		w := get(h, caller, msgURI("m1"), gifCID)
		if w.Code != http.StatusOK || !bytes.Equal(w.Body.Bytes(), gifBytes) {
			t.Fatalf("%s: %d %q", caller, w.Code, w.Body.String())
		}
		hd := w.Header()
		if hd.Get("Content-Type") != "image/gif" || hd.Get("Cache-Control") != cacheControl || hd.Get("X-Content-Type-Options") != "nosniff" ||
			!strings.Contains(hd.Get("Content-Security-Policy"), "sandbox") || hd.Get("Content-Disposition") != "" {
			t.Fatalf("%s: headers %v", caller, hd)
		}
	}
}

func TestRefused(t *testing.T) {
	_, blobs, h := fixture(t)
	cases := []struct {
		name, caller, message, cid string
		code                       int
	}{
		{"a member who left", bob, msgURI("m1"), gifCID, 404},
		{"never a member", carol, msgURI("m1"), gifCID, 404},
		{"a taken-down message", alice, msgURI("m2"), gifCID, 404},
		{"a deleted message", alice, msgURI("m3"), gifCID, 404},
		{"no such message", alice, msgURI("m9"), gifCID, 404},
		{"a CID the message doesn't use", alice, msgURI("m1"), other, 404},
		{"a type that isn't served (SVG)", alice, msgURI("m1"), svgCID, 404},
		{"a bad CID", alice, msgURI("m1"), "not-a-cid", 400},
		{"no message", alice, "", gifCID, 400},
		{"no service auth", "", msgURI("m1"), gifCID, 401},
	}
	for _, c := range cases {
		w := get(h, c.caller, c.message, c.cid)
		if w.Code != c.code {
			t.Errorf("%s: %d %s, want %d", c.name, w.Code, w.Body.String(), c.code)
		}
		if c.code == 404 && !strings.Contains(w.Body.String(), "ImageNotFound") {
			t.Errorf("%s: body %s, want ImageNotFound", c.name, w.Body.String())
		}
	}
	if blobs.calls != 0 {
		t.Fatalf("refused requests read %d blobs from the PDS", blobs.calls)
	}
}

func TestPDSFailures(t *testing.T) {
	s, blobs, h := fixture(t)
	blobs.err = indexer.ErrBlobNotFound
	if w := get(h, alice, msgURI("m1"), gifCID); w.Code != 404 {
		t.Fatalf("blob gone from the PDS: %d", w.Code)
	}
	blobs.err = errors.New("connection refused")
	if w := get(h, alice, msgURI("m1"), gifCID); w.Code != http.StatusBadGateway {
		t.Fatalf("PDS down: %d", w.Code)
	}
	s.Blobs = nil
	if w := get(h, alice, msgURI("m1"), gifCID); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("no indexer: %d", w.Code)
	}
}

package viewers_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/ipfs/go-cid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
	"github.com/adhurjaty/bspoke/backend/internal/viewerchoices"
	"github.com/adhurjaty/bspoke/backend/internal/viewers"
)

const (
	maya   = "did:plc:maya00000000000000000000"
	friend = "did:plc:friend000000000000000000"
	space  = "at:space/did:plc:group000000000000000000/social.bspoke.group/main"
)

// fakePDS is an author's repo: the current version of each record, and blobs
// (which it can forget, as a PDS does after an overwrite).
type fakePDS struct {
	mu      sync.Mutex
	records map[string]fakeRecord // by rkey
	blobs   map[string][]byte     // by CID
	down    bool
	calls   int
}

type fakeRecord struct {
	cid cid.Cid
	raw []byte
}

func newPDS() *fakePDS {
	return &fakePDS{records: map[string]fakeRecord{}, blobs: map[string][]byte{}}
}

func (p *fakePDS) Latest(_ context.Context, ref viewers.Ref) (cid.Cid, []byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls++
	if p.down {
		return cid.Undef, nil, errors.New("connection refused")
	}
	r, ok := p.records[ref.RKey]
	if !ok {
		return cid.Undef, nil, viewers.ErrGone
	}
	return r.cid, r.raw, nil
}

func (p *fakePDS) Blob(_ context.Context, _ syntax.DID, c cid.Cid, max int) ([]byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	b, ok := p.blobs[c.String()]
	if !ok {
		return nil, viewers.ErrGone
	}
	return b, nil
}

// publish writes (or overwrites) a viewer record, as the app would, and
// returns its CID. edit changes the record's fields before it's written.
func (p *fakePDS) publish(t *testing.T, rkey, html string, edit func(map[string]any)) cid.Cid {
	t.Helper()
	bc, err := viewers.BlobCID([]byte(html))
	if err != nil {
		t.Fatal(err)
	}
	rec := map[string]any{
		"$type":      "social.bspoke.viewer",
		"name":       "Big text",
		"lexicons":   []any{map[string]any{"nsid": "social.bspoke.chat.message"}, map[string]any{"nsid": "social.bspoke.chat.reaction"}},
		"apiVersion": 0,
		"html":       map[string]any{"$type": "blob", "ref": map[string]any{"$link": bc.String()}, "mimeType": "text/html", "size": len(html)},
		"createdAt":  "2027-01-02T10:00:00.000Z",
	}
	if edit != nil {
		edit(rec)
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		t.Fatal(err)
	}
	c, err := viewers.RecordCID(raw)
	if err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.records[rkey] = fakeRecord{cid: c, raw: raw}
	p.blobs[bc.String()] = []byte(html)
	return c
}

func uri(rkey string) string { return "at://" + maya + "/social.bspoke.viewer/" + rkey }

func setup(t *testing.T) (*viewers.Service, *fakePDS, *pgxpool.Pool) {
	t.Helper()
	pool := dbtest.Open(t)
	pds := newPDS()
	return &viewers.Service{DB: pool, Source: pds}, pds, pool
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestGetKeepsEveryVersion(t *testing.T) {
	ctx := context.Background()
	s, pds, _ := setup(t)
	v1 := pds.publish(t, "3abc", "<p>one</p>", func(r map[string]any) { r["description"] = "Larger messages" })
	got, err := s.Get(ctx, uri("3abc"), cid.Undef)
	must(t, err)
	if got.Cid != v1.String() || got.Name != "Big text" || got.Description == nil || *got.Description != "Larger messages" ||
		got.HtmlSize != int64(len("<p>one</p>")) || got.Author.Did != maya || got.LatestCid != nil || got.TakenDown || len(got.Lexicons) != 2 {
		t.Fatalf("Get newest = %+v", got)
	}

	// The author publishes again: the old blob is gone from the PDS.
	v2 := pds.publish(t, "3abc", "<p>two</p>", nil)
	delete(pds.blobs, mustBlob(t, "<p>one</p>"))
	if got, err = s.Get(ctx, uri("3abc"), cid.Undef); err != nil || got.Cid != v2.String() {
		t.Fatalf("Get newest after publishing again = %+v, %v; want %s", got, err, v2)
	}
	old, err := s.Get(ctx, uri("3abc"), v1)
	must(t, err)
	if old.LatestCid == nil || *old.LatestCid != v2.String() {
		t.Fatalf("v1's view = %+v; want latestCid %s", old, v2)
	}
	html, err := s.HTML(ctx, uri("3abc"), v1)
	if err != nil || string(html) != "<p>one</p>" {
		t.Fatalf("HTML(v1) = %q, %v; want bspoke's copy", html, err)
	}

	// The author deletes the record: kept versions still serve.
	delete(pds.records, "3abc")
	if html, err := s.HTML(ctx, uri("3abc"), v2); err != nil || string(html) != "<p>two</p>" {
		t.Fatalf("HTML(v2) after delete = %q, %v", html, err)
	}
	if _, err := s.Get(ctx, uri("3abc"), cid.Undef); !errors.Is(err, viewers.ErrNotFound) {
		t.Fatalf("Get newest after delete: %v; want ErrNotFound", err)
	}

	// A version bspoke never saw, and that isn't the newest, isn't found.
	other := pds.publish(t, "3other", "<p>x</p>", nil)
	if _, err := s.Get(ctx, uri("3abc"), other); !errors.Is(err, viewers.ErrNotFound) {
		t.Fatalf("Get unknown version: %v", err)
	}
}

func mustBlob(t *testing.T, html string) string {
	c, err := viewers.BlobCID([]byte(html))
	must(t, err)
	return c.String()
}

func TestUnreachablePDS(t *testing.T) {
	ctx := context.Background()
	s, pds, _ := setup(t)
	v1 := pds.publish(t, "3abc", "<p>one</p>", nil)
	pds.publish(t, "3new", "<p>new</p>", nil)
	_, err := s.Get(ctx, uri("3abc"), cid.Undef)
	must(t, err)
	pds.down = true
	if got, err := s.Get(ctx, uri("3abc"), cid.Undef); err != nil || got.Cid != v1.String() {
		t.Fatalf("Get while the PDS is down = %+v, %v; want the newest copy", got, err)
	}
	if _, err := s.Get(ctx, uri("3new"), cid.Undef); !errors.Is(err, viewers.ErrNotFound) {
		t.Fatalf("Get with no copy while the PDS is down: %v", err)
	}
}

func TestBadRecords(t *testing.T) {
	ctx := context.Background()
	s, pds, _ := setup(t)
	check := func(name string, want error) {
		t.Helper()
		if _, err := s.Get(ctx, uri("3bad"), cid.Undef); !errors.Is(err, want) {
			t.Errorf("%s: %v; want %v", name, err, want)
		}
	}
	// A CID that isn't the record's.
	pds.publish(t, "3bad", "<p>x</p>", nil)
	r := pds.records["3bad"]
	r.cid = pds.publish(t, "3other", "<p>y</p>", nil)
	pds.records["3bad"] = r
	check("wrong record CID", viewers.ErrInvalidRecord)
	// HTML that doesn't match its CID.
	pds.publish(t, "3bad", "<p>x</p>", nil)
	pds.blobs[mustBlob(t, "<p>x</p>")] = []byte("<p>swapped</p>")
	check("HTML not matching its CID", viewers.ErrInvalidRecord)
	// HTML missing from the PDS.
	pds.publish(t, "3bad", "<p>z</p>", nil)
	delete(pds.blobs, mustBlob(t, "<p>z</p>"))
	check("HTML missing", viewers.ErrInvalidRecord)
	// Records the lexicon doesn't allow.
	for name, edit := range map[string]func(map[string]any){
		"no lexicons":   func(r map[string]any) { r["lexicons"] = []any{} },
		"not an NSID":   func(r map[string]any) { r["lexicons"] = []any{map[string]any{"nsid": "chat"}} },
		"empty name":    func(r map[string]any) { r["name"] = "" },
		"not HTML":      func(r map[string]any) { r["html"].(map[string]any)["mimeType"] = "image/png" },
		"too large":     func(r map[string]any) { r["html"].(map[string]any)["size"] = 2_000_000 },
		"wrong $type":   func(r map[string]any) { r["$type"] = "social.bspoke.chat.message" },
		"bad createdAt": func(r map[string]any) { r["createdAt"] = "yesterday" },
	} {
		pds.publish(t, "3bad", "<p>"+name+"</p>", edit)
		check(name, viewers.ErrInvalidRecord)
	}
	if _, err := s.Get(ctx, "at://alice.example/social.bspoke.viewer/3abc", cid.Undef); !errors.Is(err, viewers.ErrInvalid) {
		t.Errorf("handle authority: %v; want ErrInvalid", err)
	}
	if _, err := s.Get(ctx, "at://"+maya+"/social.bspoke.chat.message/3abc", cid.Undef); !errors.Is(err, viewers.ErrInvalid) {
		t.Errorf("other collection: %v; want ErrInvalid", err)
	}
}

func TestInstallsAndChoices(t *testing.T) {
	ctx := context.Background()
	s, pds, pool := setup(t)
	choices := &viewerchoices.Service{DB: pool}
	v1 := pds.publish(t, "3abc", "<p>one</p>", nil)

	// Choosing a viewer that isn't installed fails.
	if err := choices.Put(ctx, friend, space, "general", uri("3abc")); !errors.Is(err, viewerchoices.ErrNotInstalled) {
		t.Fatalf("choosing before installing: %v", err)
	}
	if err := choices.Put(ctx, friend, space, "general", "at://"+maya+"/social.bspoke.chat.message/3abc"); !errors.Is(err, viewerchoices.ErrViewer) {
		t.Fatalf("choosing a message URI: %v", err)
	}
	inst, err := s.Install(ctx, friend, uri("3abc"), v1)
	must(t, err)
	if inst.View.Cid != v1.String() {
		t.Fatalf("Install = %+v", inst.View)
	}
	must(t, choices.Put(ctx, friend, space, "general", uri("3abc")))

	// An update: listed with latestCid once the stale check runs, installed
	// by moving the pin.
	v2 := pds.publish(t, "3abc", "<p>two</p>", nil)
	_, err = pool.Exec(ctx, `UPDATE viewers SET checked_at = now() - interval '2 hours'`)
	must(t, err)
	list, err := s.List(ctx, friend)
	must(t, err)
	if len(list) != 1 || list[0].View.Cid != v1.String() || list[0].View.LatestCid == nil || *list[0].View.LatestCid != v2.String() {
		t.Fatalf("List after the author published again = %+v", list[0].View)
	}
	_, err = s.Install(ctx, friend, uri("3abc"), v2)
	must(t, err)
	list, _ = s.List(ctx, friend)
	if len(list) != 1 || list[0].View.Cid != v2.String() || list[0].View.LatestCid != nil {
		t.Fatalf("List after updating = %+v", list[0].View)
	}

	// Uninstalling clears the choice.
	must(t, s.Uninstall(ctx, friend, uri("3abc")))
	got, _ := choices.List(ctx, friend)
	if len(got) != 0 {
		t.Fatalf("choices after uninstalling = %+v", got)
	}
	if list, _ = s.List(ctx, friend); len(list) != 0 {
		t.Fatalf("installs after uninstalling = %+v", list)
	}
}

func TestInstallLimitsAndUnsupported(t *testing.T) {
	ctx := context.Background()
	s, pds, pool := setup(t)
	for name, edit := range map[string]func(map[string]any){
		"a capability":  func(r map[string]any) { r["capabilities"] = map[string]any{"network": []any{"api.song.link"}} },
		"only messages": func(r map[string]any) { r["lexicons"] = []any{map[string]any{"nsid": "social.bspoke.chat.message"}} },
		"another lexicon": func(r map[string]any) {
			r["lexicons"] = append(r["lexicons"].([]any), map[string]any{"nsid": "community.poll.poll"})
		},
		"a newer API": func(r map[string]any) { r["apiVersion"] = 1 },
	} {
		rkey := "3u" + strings.ReplaceAll(name, " ", "")
		c := pds.publish(t, rkey, "<p>"+name+"</p>", edit)
		if _, err := s.Install(ctx, friend, uri(rkey), c); !errors.Is(err, viewers.ErrUnsupported) {
			t.Errorf("installing a viewer with %s: %v; want ErrUnsupported", name, err)
		}
	}
	// An empty capabilities object is fine.
	c := pds.publish(t, "3empty", "<p>empty</p>", func(r map[string]any) { r["capabilities"] = map[string]any{} })
	_, err := s.Install(ctx, friend, uri("3empty"), c)
	must(t, err)

	// The limit: fill up to MaxInstalls with copies of one kept version.
	_, err = pool.Exec(ctx, `
		INSERT INTO viewers (uri, author_did, latest_cid)
		SELECT 'at://`+maya+`/social.bspoke.viewer/3f' || n, $1, 'x' FROM generate_series(2, $2) n`, maya, viewers.MaxInstalls)
	must(t, err)
	_, err = pool.Exec(ctx, `
		INSERT INTO viewer_versions (uri, cid, record, html) SELECT uri, 'x', '{}', '' FROM viewers WHERE latest_cid = 'x'`)
	must(t, err)
	_, err = pool.Exec(ctx, `INSERT INTO viewer_installs (did, uri, cid) SELECT $1, uri, 'x' FROM viewers WHERE latest_cid = 'x'`, friend)
	must(t, err)
	c2 := pds.publish(t, "3full", "<p>full</p>", nil)
	if _, err := s.Install(ctx, friend, uri("3full"), c2); !errors.Is(err, viewers.ErrTooMany) {
		t.Fatalf("installing past the limit: %v", err)
	}
	// Moving an install already kept is always allowed.
	c3 := pds.publish(t, "3empty", "<p>empty 2</p>", nil)
	if _, err := s.Install(ctx, friend, uri("3empty"), c3); err != nil {
		t.Fatalf("updating at the limit: %v", err)
	}
}

func TestTakedowns(t *testing.T) {
	ctx := context.Background()
	s, pds, pool := setup(t)
	v1 := pds.publish(t, "3abc", "<p>one</p>", nil)
	_, err := s.Install(ctx, friend, uri("3abc"), v1)
	must(t, err)
	v2 := pds.publish(t, "3abc", "<p>two</p>", nil)
	_, err = s.Get(ctx, uri("3abc"), cid.Undef)
	must(t, err)

	// One version down.
	_, err = pool.Exec(ctx, `INSERT INTO viewer_takedowns (uri, cid) VALUES ($1, $2)`, uri("3abc"), v1.String())
	must(t, err)
	if _, err := s.HTML(ctx, uri("3abc"), v1); !errors.Is(err, viewers.ErrTakenDown) {
		t.Fatalf("HTML of a taken-down version: %v", err)
	}
	list, _ := s.List(ctx, friend)
	if len(list) != 1 || !list[0].View.TakenDown {
		t.Fatalf("the install isn't marked taken down: %+v", list)
	}
	if _, err := s.HTML(ctx, uri("3abc"), v2); err != nil {
		t.Fatalf("the other version should still serve: %v", err)
	}
	// Every version down.
	_, err = pool.Exec(ctx, `INSERT INTO viewer_takedowns (uri) VALUES ($1)`, uri("3abc"))
	must(t, err)
	if _, err := s.Install(ctx, friend, uri("3abc"), v2); !errors.Is(err, viewers.ErrTakenDown) {
		t.Fatalf("installing a taken-down viewer: %v", err)
	}
	if v, err := s.Get(ctx, uri("3abc"), v2); err != nil || !v.TakenDown {
		t.Fatalf("Get still describes it, marked: %+v, %v", v, err)
	}
}

func TestReports(t *testing.T) {
	ctx := context.Background()
	s, pds, pool := setup(t)
	var heard []viewers.Report
	s.Reported = func(_ context.Context, r viewers.Report) { heard = append(heard, r) }
	v1 := pds.publish(t, "3abc", "<p>one</p>", nil)
	if err := s.CreateReport(ctx, maya, uri("3abc"), v1, "spam", ""); !errors.Is(err, viewers.ErrSelf) {
		t.Fatalf("reporting your own viewer: %v", err)
	}
	must(t, s.CreateReport(ctx, friend, uri("3abc"), v1, "privacy", "sends my messages somewhere"))
	must(t, s.CreateReport(ctx, friend, uri("3abc"), v1, "spam", "")) // replaces
	var n int
	var reason string
	must(t, pool.QueryRow(ctx, `SELECT count(*), max(reason) FROM viewer_reports`).Scan(&n, &reason))
	if n != 1 || reason != "spam" {
		t.Fatalf("reports: %d, %q; want one, replaced", n, reason)
	}
	if len(heard) != 2 || heard[0].Name != "Big text" || heard[0].Reason != "privacy" || heard[0].CID != v1.String() {
		t.Fatalf("moderators heard %+v", heard)
	}
}

// PDSSource against a PDS over HTTP.
func TestPDSSource(t *testing.T) {
	ctx := context.Background()
	var rec []byte
	var recCID cid.Cid
	html := []byte("<p>hi</p>")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		switch {
		case r.URL.Path == "/xrpc/com.atproto.repo.getRecord" && q.Get("rkey") == "3abc" && q.Get("collection") == "social.bspoke.viewer" && q.Get("repo") == maya:
			fmt.Fprintf(w, `{"uri":"%s","cid":"%s","value":%s}`, uri("3abc"), recCID, rec)
		case r.URL.Path == "/xrpc/com.atproto.sync.getBlob" && q.Get("did") == maya:
			_, _ = w.Write(html)
		default:
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"error":"RecordNotFound"}`)
		}
	}))
	defer srv.Close()
	dir := identity.NewMockDirectory()
	dir.Insert(identity.Identity{DID: syntax.DID(maya), Handle: "maya.example", Services: map[string]identity.ServiceEndpoint{
		"atproto_pds": {Type: "AtprotoPersonalDataServer", URL: srv.URL},
	}})
	src := &viewers.PDSSource{Dir: dir, HTTP: srv.Client()}

	pds := newPDS()
	recCID = pds.publish(t, "3abc", string(html), nil)
	rec = pds.records["3abc"].raw
	c, raw, err := src.Latest(ctx, viewers.Ref{DID: maya, RKey: "3abc"})
	if err != nil || !c.Equals(recCID) || string(raw) != string(rec) {
		t.Fatalf("Latest = %s, %s, %v", c, raw, err)
	}
	if _, _, err := src.Latest(ctx, viewers.Ref{DID: maya, RKey: "3gone"}); !errors.Is(err, viewers.ErrGone) {
		t.Fatalf("Latest of a missing record: %v; want ErrGone", err)
	}
	bc, _ := viewers.BlobCID(html)
	b, err := src.Blob(ctx, maya, bc, 100)
	if err != nil || string(b) != string(html) {
		t.Fatalf("Blob = %q, %v", b, err)
	}
	if _, err := src.Blob(ctx, maya, bc, 3); err == nil {
		t.Fatal("a blob over the limit should fail")
	}

	// And the service on top, end to end.
	s := &viewers.Service{DB: dbtest.Open(t), Source: src}
	v, err := s.Get(ctx, uri("3abc"), cid.Undef)
	if err != nil || v.Cid != recCID.String() {
		t.Fatalf("Get through HTTP = %+v, %v", v, err)
	}
}

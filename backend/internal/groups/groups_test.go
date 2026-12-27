package groups

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/bluesky-social/indigo/atproto/syntax"
	lexutil "github.com/bluesky-social/indigo/lex/util"
	"github.com/ipfs/go-cid"
	mh "github.com/multiformats/go-multihash"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
	"github.com/adhurjaty/bspoke/backend/internal/pds"
)

const (
	owner = syntax.DID("did:plc:owner000000000000000000")
	other = syntax.DID("did:plc:other000000000000000000")
)

// fakePDS records what the service does and can fail a call once.
type fakePDS struct {
	accounts map[string]string // handle -> password
	spaces   map[string]bool
	records  map[string]any // space/collection/rkey -> record
	members  map[string][]pds.Member
	calls    map[string]int
	failOnce string
}

func newFakePDS() *fakePDS {
	return &fakePDS{accounts: map[string]string{}, spaces: map[string]bool{}, records: map[string]any{}, members: map[string][]pds.Member{}, calls: map[string]int{}}
}

func (f *fakePDS) step(name string) error {
	f.calls[name]++
	if f.failOnce == name {
		f.failOnce = ""
		return errors.New("injected failure in " + name)
	}
	return nil
}

func did(handle string) string { return "did:plc:" + strings.SplitN(handle, ".", 2)[0] }

func (f *fakePDS) CreateAccount(_ context.Context, handle, email, password string) (*pds.Session, error) {
	if err := f.step("CreateAccount"); err != nil {
		return nil, err
	}
	if _, ok := f.accounts[handle]; ok {
		return nil, &pds.Error{Method: "createAccount", Status: 400, Name: "InvalidRequest", Message: "Handle already taken: " + handle}
	}
	f.accounts[handle] = password
	return &pds.Session{DID: did(handle), Handle: handle}, nil
}

func (f *fakePDS) CreateSession(_ context.Context, id, password string) (*pds.Session, error) {
	if err := f.step("CreateSession"); err != nil {
		return nil, err
	}
	for h, pw := range f.accounts {
		if (h == id || did(h) == id) && pw == password {
			return &pds.Session{DID: did(h), Handle: h}, nil
		}
	}
	return nil, &pds.Error{Method: "createSession", Status: 401, Name: "AuthenticationRequired"}
}

func (f *fakePDS) CreateSpace(_ context.Context, s *pds.Session, spaceType, skey string) (string, error) {
	if err := f.step("CreateSpace"); err != nil {
		return "", err
	}
	uri := fmt.Sprintf("at:space/%s/%s/%s", s.DID, spaceType, skey)
	if f.spaces[uri] {
		return "", &pds.Error{Method: "createSpace", Status: 400, Name: "SpaceAlreadyExists"}
	}
	f.spaces[uri] = true
	return uri, nil
}

func (f *fakePDS) PutRecord(_ context.Context, s *pds.Session, space, collection, rkey string, record any) error {
	if err := f.step("PutRecord"); err != nil {
		return err
	}
	f.records[space+"/"+collection+"/"+rkey] = record
	return nil
}

func (f *fakePDS) PutMembers(_ context.Context, s *pds.Session, space string, members []pds.Member) error {
	if err := f.step("PutMembers"); err != nil {
		return err
	}
	// Like the real PDS: adds members or updates their access, leaving the rest.
next:
	for _, m := range members {
		for i, cur := range f.members[space] {
			if cur.DID == m.DID {
				f.members[space][i] = m
				continue next
			}
		}
		f.members[space] = append(f.members[space], m)
	}
	return nil
}

func (f *fakePDS) RemoveMembers(_ context.Context, s *pds.Session, space string, dids []string) error {
	if err := f.step("RemoveMembers"); err != nil {
		return err
	}
	kept := f.members[space][:0]
	for _, m := range f.members[space] {
		if !slices.Contains(dids, m.DID) {
			kept = append(kept, m)
		}
	}
	f.members[space] = kept
	return nil
}

func (f *fakePDS) DeleteRecord(_ context.Context, s *pds.Session, space, collection, rkey string) error {
	if err := f.step("DeleteRecord"); err != nil {
		return err
	}
	delete(f.records, space+"/"+collection+"/"+rkey)
	return nil
}

func (f *fakePDS) UploadBlob(_ context.Context, s *pds.Session, mimeType string, data []byte) (*lexutil.LexBlob, error) {
	if err := f.step("uploadBlob"); err != nil {
		return nil, err
	}
	sum, err := mh.Sum(data, mh.SHA2_256, -1)
	if err != nil {
		return nil, err
	}
	return &lexutil.LexBlob{Ref: lexutil.LexLink(cid.NewCidV1(cid.Raw, sum)), MimeType: mimeType, Size: int64(len(data))}, nil
}

func (f *fakePDS) DeleteSpace(_ context.Context, s *pds.Session, space string) error {
	if err := f.step("DeleteSpace"); err != nil {
		return err
	}
	delete(f.spaces, space)
	delete(f.members, space)
	for k := range f.records {
		if strings.HasPrefix(k, space+"/") {
			delete(f.records, k)
		}
	}
	return nil
}

func (f *fakePDS) AccountExists(_ context.Context, id string) (bool, error) {
	if err := f.step("AccountExists"); err != nil {
		return false, err
	}
	for h := range f.accounts {
		if did(h) == id {
			return true, nil
		}
	}
	return false, nil
}

func (f *fakePDS) DeleteAccount(_ context.Context, id string) error {
	if err := f.step("DeleteAccount"); err != nil {
		return err
	}
	for h := range f.accounts {
		if did(h) == id {
			delete(f.accounts, h)
		}
	}
	return nil
}

func newService(t *testing.T, p PDS) *Service {
	return &Service{DB: dbtest.Open(t), PDS: p, Secret: []byte("test-secret-test-secret-test-secret"), HandleDomain: "test", EmailDomain: "example.test", InviteBaseURL: "https://bspoke.test/i/", Creators: []string{owner.String()}}
}

func TestCreateAndList(t *testing.T) {
	ctx := context.Background()
	f := newFakePDS()
	s := newService(t, f)

	g, err := s.Create(ctx, owner, CreateInput{Name: "  Hiking crew ", Description: "weekend trips", ClientKey: "key-00000001"})
	if err != nil {
		t.Fatal(err)
	}
	if g.Name != "Hiking crew" || g.Owner != owner.String() || *g.Description != "weekend trips" || !strings.HasPrefix(g.Space, "at:space/did:plc:g-") || !strings.HasSuffix(g.Space, "/social.bspoke.group/main") {
		t.Fatalf("unexpected view: %+v", g)
	}
	if got := f.members[g.Space]; len(got) != 1 || got[0] != (pds.Member{DID: owner.String(), Read: true, Write: true}) {
		t.Fatalf("members = %+v", got)
	}
	if f.records[g.Space+"/social.bspoke.group.profile/self"] == nil || f.records[g.Space+"/social.bspoke.group.member/"+owner.String()] == nil {
		t.Fatalf("profile or member record missing: %v", f.records)
	}

	// Same client key: same group, nothing created again.
	again, err := s.Create(ctx, owner, CreateInput{Name: "Hiking crew", ClientKey: "key-00000001"})
	if err != nil || again.Space != g.Space {
		t.Fatalf("retry = %+v, %v; want the same group", again, err)
	}
	if f.calls["CreateAccount"] != 1 || f.calls["CreateSpace"] != 1 {
		t.Fatalf("retry repeated work: %v", f.calls)
	}

	second, err := s.Create(ctx, owner, CreateInput{Name: "Book club", ClientKey: "key-00000002"})
	if err != nil {
		t.Fatal(err)
	}
	list, err := s.List(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].Space != second.Space || list[1].Space != g.Space {
		t.Fatalf("list = %+v, want newest first", list)
	}
	if list, _ := s.List(ctx, other); len(list) != 0 {
		t.Fatalf("non-member sees %d groups", len(list))
	}
}

func TestRetryResumesAfterFailure(t *testing.T) {
	ctx := context.Background()
	for _, step := range []string{"CreateSpace", "PutRecord", "PutMembers"} {
		t.Run(step, func(t *testing.T) {
			f := newFakePDS()
			s := newService(t, f)
			f.failOnce = step
			in := CreateInput{Name: "Flaky", ClientKey: "key-flaky-01"}
			if _, err := s.Create(ctx, owner, in); err == nil {
				t.Fatal("first attempt should fail")
			}
			if list, _ := s.List(ctx, owner); len(list) != 0 {
				t.Fatal("a half-created group is listed")
			}
			g, err := s.Create(ctx, owner, in)
			if err != nil {
				t.Fatal(err)
			}
			if f.calls["CreateAccount"] != 1 || len(f.accounts) != 1 || len(f.spaces) != 1 {
				t.Fatalf("retry made duplicates: calls %v, %d accounts, %d spaces", f.calls, len(f.accounts), len(f.spaces))
			}
			if list, _ := s.List(ctx, owner); len(list) != 1 || list[0].Space != g.Space {
				t.Fatalf("list = %+v", list)
			}
		})
	}
}

// An earlier attempt created the account but crashed before recording it.
func TestRetryAdoptsUnrecordedAccount(t *testing.T) {
	ctx := context.Background()
	f := newFakePDS()
	s := newService(t, f)
	f.failOnce = "CreateSpace"
	in := CreateInput{Name: "Crashy", ClientKey: "key-crashy-1"}
	_, _ = s.Create(ctx, owner, in)
	if _, err := s.DB.Exec(ctx, `UPDATE groups SET authority_did = NULL`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Create(ctx, owner, in); err != nil {
		t.Fatal(err)
	}
	if len(f.accounts) != 1 || f.calls["CreateSession"] != 1 {
		t.Fatalf("want the existing account reused: %d accounts, calls %v", len(f.accounts), f.calls)
	}
}

func TestValidation(t *testing.T) {
	for name, in := range map[string]CreateInput{
		"empty name": {Name: "   ", ClientKey: "key-00000001"},
		"long name":  {Name: strings.Repeat("a", 65), ClientKey: "key-00000001"},
		"short key":  {Name: "ok", ClientKey: "short"},
		"long desc":  {Name: "ok", Description: strings.Repeat("é", 301), ClientKey: "key-00000001"},
	} {
		if err := validate(CreateInput{Name: strings.TrimSpace(in.Name), Description: in.Description, ClientKey: in.ClientKey}); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: err = %v, want ErrInvalid", name, err)
		}
	}
	if err := validate(CreateInput{Name: strings.Repeat("👍🏽", 64), ClientKey: "key-00000001"}); err != nil {
		t.Errorf("64 emoji graphemes should be allowed: %v", err)
	}
}

func TestCreationNeedsMembership(t *testing.T) {
	ctx, s := context.Background(), newService(t, newFakePDS())
	if _, err := s.Create(ctx, other, CreateInput{Name: "Mine", ClientKey: "client-key-2"}); !errors.Is(err, ErrCreationNotAllowed) {
		t.Fatalf("stranger: err = %v, want ErrCreationNotAllowed", err)
	}
	g, err := s.Create(ctx, owner, CreateInput{Name: "Hikers", ClientKey: "client-key-1"})
	if err != nil {
		t.Fatal(err)
	}
	link, err := s.InviteLink(ctx, owner, g.Space, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Join(ctx, other, code(t, link.Url)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Create(ctx, other, CreateInput{Name: "Mine", ClientKey: "client-key-2"}); err != nil {
		t.Fatalf("member of a group: %v", err)
	}
	s.Creators = []string{"*"}
	if _, err := s.Create(ctx, "did:plc:anyone00000000000000000", CreateInput{Name: "Any", ClientKey: "client-key-3"}); err != nil {
		t.Fatalf("with Creators = *: %v", err)
	}
}

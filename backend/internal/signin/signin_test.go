package signin

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
	"github.com/adhurjaty/bspoke/backend/internal/pds"
)

type fakeVerifier map[string]*Claims // token -> claims

func (f fakeVerifier) Verify(_ context.Context, raw string) (*Claims, error) {
	if c, ok := f[raw]; ok {
		return c, nil
	}
	return nil, ErrInvalidToken
}

type fakePDS struct {
	accounts   map[string]string // handle -> password
	reserved   map[string]bool
	failCreate bool
	creates    int
}

func did(handle string) string { return "did:plc:" + strings.ReplaceAll(handle, ".", "-") }

func (f *fakePDS) CreateAccount(_ context.Context, handle, email, password string) (*pds.Session, error) {
	f.creates++
	if f.reserved[handle] {
		return nil, &pds.Error{Name: "InvalidRequest", Message: "Reserved handle"}
	}
	if _, ok := f.accounts[handle]; ok {
		return nil, &pds.Error{Name: "InvalidRequest", Message: "Handle already taken: " + handle}
	}
	f.accounts[handle] = password
	if f.failCreate {
		// The account exists, but the caller never hears back.
		f.failCreate = false
		return nil, errors.New("connection reset")
	}
	return &pds.Session{DID: did(handle), Handle: handle, AccessJwt: "a", RefreshJwt: "r"}, nil
}

func (f *fakePDS) CreateSession(_ context.Context, id, password string) (*pds.Session, error) {
	for h, pw := range f.accounts {
		if (h == id || did(h) == id) && pw == password {
			return &pds.Session{DID: did(h), Handle: h, AccessJwt: "a2", RefreshJwt: "r2"}, nil
		}
	}
	return nil, &pds.Error{Name: "AuthenticationRequired", Message: "Invalid identifier or password"}
}

func newService(t *testing.T, f *fakePDS) *Service {
	return &Service{
		DB: dbtest.Open(t), PDS: f, Secret: []byte("test-bridge-secret-test-bridge-secret"),
		HandleDomain: "bspoke.test", EmailDomain: "users.bspoke.test",
		Invites: fakeInvites{validCode: true},
		Verifier: fakeVerifier{
			"alice":  {Subject: "sub-alice", GivenName: "Alice", Email: "alice@example.com"},
			"alice2": {Subject: "sub-alice2", GivenName: "Alice", Email: "alice.two@example.com"},
			"emoji":  {Subject: "sub-emoji", Name: "🙂", Email: "zoë.o'brien@example.com"},
		},
		AppleVerifier: fakeVerifier{
			"bob":         {Subject: "001234.bob", Email: "x7k2qp9@privaterelay.appleid.com"},
			"carol":       {Subject: "001234.carol", Email: "carol.smith@icloud.com"},
			"apple-alice": {Subject: "sub-alice", Email: "a1b2c3@privaterelay.appleid.com"},
		},
	}
}

const validCode = "valid-invite-code"

type fakeInvites map[string]bool

func (f fakeInvites) ValidInvite(_ context.Context, code string) (bool, error) { return f[code], nil }

func TestGoogleSignUpNeedsInvite(t *testing.T) {
	ctx := context.Background()
	f := &fakePDS{accounts: map[string]string{}, reserved: map[string]bool{}}
	s := newService(t, f)

	if _, err := s.Google(ctx, "alice", ""); !errors.Is(err, ErrInviteRequired) {
		t.Fatalf("no code: err = %v, want ErrInviteRequired", err)
	}
	if _, err := s.Google(ctx, "alice", "reset-code"); !errors.Is(err, ErrInvalidInvite) {
		t.Fatalf("bad code: err = %v, want ErrInvalidInvite", err)
	}
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM identities`).Scan(&n); err != nil || n != 0 || f.creates != 0 {
		t.Fatalf("refused sign-ups left %d identities and %d account creations", n, f.creates)
	}
	if r, err := s.Google(ctx, "alice", validCode); err != nil || !r.Created {
		t.Fatalf("with a code: %+v, %v", r, err)
	}
	// Once the account exists, no code is needed.
	if r, err := s.Google(ctx, "alice", ""); err != nil || r.Created {
		t.Fatalf("existing account without a code: %+v, %v", r, err)
	}
}

func TestGoogleSignIn(t *testing.T) {
	ctx := context.Background()
	f := &fakePDS{accounts: map[string]string{}, reserved: map[string]bool{}}
	s := newService(t, f)

	first, err := s.Google(ctx, "alice", validCode)
	if err != nil || !first.Created || first.Session.Handle != "alice.bspoke.test" {
		t.Fatalf("first sign-in = %+v, %v", first, err)
	}
	again, err := s.Google(ctx, "alice", validCode)
	if err != nil || again.Created || again.Session.DID != first.Session.DID {
		t.Fatalf("second sign-in = %+v, %v; want the same account", again, err)
	}
	// Another Alice gets a numbered handle.
	other, err := s.Google(ctx, "alice2", validCode)
	if err != nil || !strings.HasPrefix(other.Session.Handle, "alice-") || other.Session.DID == first.Session.DID {
		t.Fatalf("second Alice = %+v, %v", other, err)
	}
	if _, err := s.Google(ctx, "forged", validCode); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("bad token: %v", err)
	}
	var n int
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM accounts`).Scan(&n)
	if n != 2 {
		t.Fatalf("%d accounts recorded, want 2", n)
	}
}

func TestGoogleSignInFallbacks(t *testing.T) {
	ctx := context.Background()
	f := &fakePDS{accounts: map[string]string{}, reserved: map[string]bool{"alice.bspoke.test": true}}
	s := newService(t, f)
	r, err := s.Google(ctx, "alice", validCode)
	if err != nil || !strings.HasPrefix(r.Session.Handle, "alice-") {
		t.Fatalf("reserved base: %+v, %v", r, err)
	}
	// No usable name: falls back to the email's letters.
	r, err = s.Google(ctx, "emoji", validCode)
	if err != nil || r.Session.Handle != "zoeobrien.bspoke.test" {
		t.Fatalf("emoji name: %+v, %v", r, err)
	}
}

// The PDS created the account but the response was lost: the retry signs in
// to that account instead of creating a second one.
func TestGoogleSignInRetryAfterLostResponse(t *testing.T) {
	ctx := context.Background()
	f := &fakePDS{accounts: map[string]string{}, reserved: map[string]bool{}, failCreate: true}
	s := newService(t, f)
	if _, err := s.Google(ctx, "alice", validCode); err == nil {
		t.Fatal("first attempt should fail")
	}
	r, err := s.Google(ctx, "alice", validCode)
	if err != nil || !r.Created || r.Session.Handle != "alice.bspoke.test" {
		t.Fatalf("retry = %+v, %v", r, err)
	}
	if len(f.accounts) != 1 || f.creates != 1 {
		t.Fatalf("retry created another account: %d accounts, %d creates", len(f.accounts), f.creates)
	}
}

func TestHandleBase(t *testing.T) {
	for _, tc := range []struct {
		c    Claims
		want string
	}{
		{Claims{GivenName: "José"}, "jose"},
		{Claims{GivenName: "Al", Name: "Al B", Email: "x@y.z"}, "alb"},
		{Claims{GivenName: "Bartholomew-Alexander"}, "bartholomewal"},
		{Claims{Email: "a@b.c"}, "user"},
	} {
		if got := handleBase(&tc.c); got != tc.want {
			t.Errorf("handleBase(%+v) = %q, want %q", tc.c, got, tc.want)
		}
	}
}

func TestAppleSignIn(t *testing.T) {
	ctx := context.Background()
	f := &fakePDS{accounts: map[string]string{}, reserved: map[string]bool{}}
	s := newService(t, f)

	if _, err := s.Apple(ctx, "bob", "", "Bob"); !errors.Is(err, ErrInviteRequired) {
		t.Fatalf("no code: err = %v, want ErrInviteRequired", err)
	}
	// The name the app passes (Apple sends it once) suggests the handle.
	first, err := s.Apple(ctx, "bob", validCode, "Bob")
	if err != nil || !first.Created || first.Session.Handle != "bob.bspoke.test" {
		t.Fatalf("first sign-in = %+v, %v", first, err)
	}
	// Later sign-ins come without a name and still find the account.
	again, err := s.Apple(ctx, "bob", "", "")
	if err != nil || again.Created || again.Session.DID != first.Session.DID {
		t.Fatalf("second sign-in = %+v, %v", again, err)
	}
	// No name: a real email's local part is used, but never a relay address.
	if r, err := s.Apple(ctx, "carol", validCode, ""); err != nil || r.Session.Handle != "carolsmith.bspoke.test" {
		t.Fatalf("carol = %+v, %v", r, err)
	}
	// The same subject at Google and Apple is two different people.
	g, err := s.Google(ctx, "alice", validCode)
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.Apple(ctx, "apple-alice", validCode, "")
	if err != nil || a.Session.DID == g.Session.DID || a.Session.Handle != "user.bspoke.test" {
		t.Fatalf("apple alice = %+v, %v; want her own account, handle from no name and a relay email", a, err)
	}
	if _, err := s.Apple(ctx, "forged", validCode, ""); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("bad token: err = %v", err)
	}
	s.AppleVerifier = nil
	if _, err := s.Apple(ctx, "bob", "", ""); !errors.Is(err, ErrAppleDisabled) {
		t.Fatalf("not configured: err = %v", err)
	}
}

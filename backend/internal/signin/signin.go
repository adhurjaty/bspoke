// Package signin turns Apple/Google sign-ins into accounts on our PDS.
//
// The backend creates each user's account (the S3 approach): its password is
// derived from a server secret and the provider's user ID, so nothing
// per-user is stored, and signing in again on another device makes a new
// session without revoking the others. The app then talks to the PDS
// directly with the returned session.
package signin

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/text/unicode/norm"

	"github.com/adhurjaty/bspoke/backend/internal/pds"
)

// PDS is the subset of the PDS client sign-in uses.
type PDS interface {
	CreateAccount(ctx context.Context, handle, email, password string) (*pds.Session, error)
	CreateSession(ctx context.Context, identifier, password string) (*pds.Session, error)
}

// Invites checks invite codes; bspoke only creates accounts for people
// joining with one. groups.Service implements it.
type Invites interface {
	ValidInvite(ctx context.Context, code string) (bool, error)
}

var (
	// ErrInviteRequired: a new account was needed and no code was given.
	ErrInviteRequired = errors.New("an invite is required to create an account")
	// ErrInvalidInvite: a new account was needed and the code isn't valid.
	ErrInvalidInvite = errors.New("invalid invite")
)

// Service signs Google and Apple users in.
type Service struct {
	Invites       Invites // gates account creation
	DB            *pgxpool.Pool
	PDS           PDS
	Verifier      Verifier // Google ID tokens
	AppleVerifier Verifier // Apple identity tokens; nil turns Apple sign-in off
	Secret        []byte   // derives account passwords; never rotate without migrating them
	HandleDomain  string   // users get <name>.<HandleDomain>
	EmailDomain   string   // placeholder emails <name>@<EmailDomain>
}

// Result is a session on our PDS.
type Result struct {
	Session *pds.Session
	Created bool
}

// maxHandleAttempts bounds how many handles are tried for a new account.
const maxHandleAttempts = 8

// Google signs in with a Google ID token. A first sign-in creates the
// account, which needs a valid invite code; later ones ignore the code.
func (s *Service) Google(ctx context.Context, idToken, inviteCode string) (*Result, error) {
	c, err := s.Verifier.Verify(ctx, idToken)
	if err != nil {
		return nil, err
	}
	return s.signIn(ctx, "google", c, inviteCode)
}

func (s *Service) signIn(ctx context.Context, provider string, c *Claims, inviteCode string) (*Result, error) {
	password := s.password(provider, c.Subject)
	var existing *string
	err := s.DB.QueryRow(ctx, `SELECT did FROM identities WHERE provider = $1 AND subject = $2`, provider, c.Subject).Scan(&existing)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if existing == nil {
		// Checked before anything is written, so turned-away sign-ins leave no trace.
		if inviteCode == "" {
			return nil, ErrInviteRequired
		}
		ok, err := s.Invites.ValidInvite(ctx, inviteCode)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, ErrInvalidInvite
		}
	}
	if _, err := s.DB.Exec(ctx, `
		INSERT INTO identities (provider, subject) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
		provider, c.Subject); err != nil {
		return nil, err
	}
	var handle, did *string
	if err := s.DB.QueryRow(ctx, `SELECT handle, did FROM identities WHERE provider = $1 AND subject = $2`,
		provider, c.Subject).Scan(&handle, &did); err != nil {
		return nil, err
	}
	if did != nil {
		sess, err := s.PDS.CreateSession(ctx, *did, password)
		if err != nil {
			return nil, fmt.Errorf("signing in to %s: %w", *did, err)
		}
		return &Result{Session: sess}, nil
	}

	base := handleBase(c)
	for attempt := 0; attempt < maxHandleAttempts; attempt++ {
		var candidate string
		if attempt == 0 && handle != nil {
			// An earlier attempt may have created this account and then failed.
			if sess, err := s.PDS.CreateSession(ctx, *handle, password); err == nil {
				return s.finish(ctx, provider, c.Subject, sess)
			}
			candidate = *handle
		} else {
			candidate = s.candidate(base, attempt)
		}
		if _, err := s.DB.Exec(ctx, `UPDATE identities SET handle = $3 WHERE provider = $1 AND subject = $2`,
			provider, c.Subject, candidate); err != nil {
			return nil, err
		}
		local := strings.TrimSuffix(candidate, "."+s.HandleDomain)
		sess, err := s.PDS.CreateAccount(ctx, candidate, local+"@"+s.EmailDomain, password)
		if err == nil {
			return s.finish(ctx, provider, c.Subject, sess)
		}
		if !handleUnavailable(err) {
			return nil, fmt.Errorf("creating account %s: %w", candidate, err)
		}
	}
	return nil, fmt.Errorf("no free handle for %q after %d tries", base, maxHandleAttempts)
}

func (s *Service) finish(ctx context.Context, provider, subject string, sess *pds.Session) (*Result, error) {
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE identities SET did = $3, handle = $4 WHERE provider = $1 AND subject = $2`,
			provider, subject, sess.DID, sess.Handle); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO accounts (did) VALUES ($1) ON CONFLICT DO NOTHING`, sess.DID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return &Result{Session: sess, Created: true}, nil
}

// ErrAppleDisabled: Apple sign-in isn't configured on this server.
var ErrAppleDisabled = errors.New("sign in with Apple isn't available")

// Apple signs in with a Sign in with Apple identity token, as Google does.
// givenName is what the app got from Apple: Apple shares the name only on
// the first sign-in and never in the token, so it only suggests a handle.
func (s *Service) Apple(ctx context.Context, identityToken, inviteCode, givenName string) (*Result, error) {
	if s.AppleVerifier == nil {
		return nil, ErrAppleDisabled
	}
	verified, err := s.AppleVerifier.Verify(ctx, identityToken)
	if err != nil {
		return nil, err
	}
	c := *verified
	c.GivenName = givenName
	if strings.HasSuffix(strings.ToLower(c.Email), "@privaterelay.appleid.com") {
		c.Email = "" // a random relay address makes a poor handle
	}
	return s.signIn(ctx, "apple", &c, inviteCode)
}

func (s *Service) password(provider, subject string) string {
	m := hmac.New(sha256.New, s.Secret)
	m.Write([]byte("password:" + provider + ":" + subject))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// The PDS allows 3 to 18 characters before the domain.
const minLocal, maxLocal = 3, 18

// handleBase suggests the start of a handle from the user's name or email:
// lowercase ASCII letters and digits only.
func handleBase(c *Claims) string {
	for _, src := range []string{c.GivenName, c.Name, strings.SplitN(c.Email, "@", 2)[0]} {
		var b strings.Builder
		for _, r := range norm.NFKD.String(strings.ToLower(src)) {
			if r < unicode.MaxASCII && (unicode.IsLetter(r) || unicode.IsDigit(r)) {
				b.WriteRune(r)
			}
		}
		if out := b.String(); len(out) >= minLocal {
			return out[:min(len(out), maxLocal-5)] // room for "-NNNN"
		}
	}
	return "user"
}

// candidate is the base on the first try, then the base plus random digits.
func (s *Service) candidate(base string, attempt int) string {
	if attempt == 0 {
		return base + "." + s.HandleDomain
	}
	n, _ := rand.Int(rand.Reader, big.NewInt(10000))
	return fmt.Sprintf("%s-%04d.%s", base, n.Int64(), s.HandleDomain)
}

func handleUnavailable(err error) bool {
	var e *pds.Error
	if !errors.As(err, &e) {
		return false
	}
	// The PDS reports taken and reserved handles as InvalidRequest.
	return e.Name == "HandleNotAvailable" || e.Name == "InvalidHandle" ||
		(e.Name == "InvalidRequest" && strings.Contains(strings.ToLower(e.Message), "handle"))
}

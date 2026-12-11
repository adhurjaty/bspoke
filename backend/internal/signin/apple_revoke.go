package signin

import (
	"context"
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

// AppleRevoker revokes bspoke's access to an Apple ID when its account is
// deleted (M5-D4). Apple only hands out tokens to revoke in exchange for a
// sign-in's one-time authorization code, so the app signs in with Apple
// again and passes that code; nothing is stored from sign-up.
type AppleRevoker struct {
	TeamID, KeyID string
	ClientID      string // the app's bundle ID, the identity tokens' audience
	Key           *ecdsa.PrivateKey
	// Verifier checks the identity token the exchange returns, which says
	// whose Apple ID the code belongs to.
	Verifier Verifier
	HTTP     *http.Client
	BaseURL  string // default https://appleid.apple.com
}

// NewAppleRevoker parses a Sign in with Apple key (the .p8 file's PEM).
func NewAppleRevoker(teamID, keyID, clientID string, keyPEM []byte, v Verifier) (*AppleRevoker, error) {
	block, _ := pem.Decode(keyPEM)
	if block == nil {
		return nil, errors.New("apple key: no PEM block")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("apple key: %w", err)
	}
	ec, ok := k.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("apple key: not an EC key")
	}
	return &AppleRevoker{TeamID: teamID, KeyID: keyID, ClientID: clientID, Key: ec, Verifier: v}, nil
}

// Revoke exchanges code for Apple's tokens and revokes them, after checking
// the code is subject's (the Apple user the account was made with).
func (a *AppleRevoker) Revoke(ctx context.Context, code, subject string) error {
	secret, err := a.clientSecret()
	if err != nil {
		return err
	}
	var tok struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		IDToken      string `json:"id_token"`
	}
	if err := a.post(ctx, "/auth/token", url.Values{
		"client_id": {a.ClientID}, "client_secret": {secret},
		"code": {code}, "grant_type": {"authorization_code"},
	}, &tok); err != nil {
		return fmt.Errorf("exchanging the code: %w", err)
	}
	c, err := a.Verifier.Verify(ctx, tok.IDToken)
	if err != nil {
		return fmt.Errorf("exchanged identity token: %w", err)
	}
	if c.Subject != subject {
		return errors.New("the code is for a different Apple ID")
	}
	// Revoking the refresh token ends the authorization (and its access
	// tokens); an access token is the fallback.
	token, hint := tok.RefreshToken, "refresh_token"
	if token == "" {
		token, hint = tok.AccessToken, "access_token"
	}
	if token == "" {
		return errors.New("apple returned no token to revoke")
	}
	if err := a.post(ctx, "/auth/revoke", url.Values{
		"client_id": {a.ClientID}, "client_secret": {secret},
		"token": {token}, "token_type_hint": {hint},
	}, nil); err != nil {
		return fmt.Errorf("revoking: %w", err)
	}
	return nil
}

// clientSecret is the short-lived JWT Apple takes as the client secret.
func (a *AppleRevoker) clientSecret() (string, error) {
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: a.Key},
		(&jose.SignerOptions{}).WithHeader("kid", a.KeyID))
	if err != nil {
		return "", err
	}
	now := time.Now()
	return jwt.Signed(signer).Claims(jwt.Claims{
		Issuer: a.TeamID, Subject: a.ClientID, Audience: jwt.Audience{"https://appleid.apple.com"},
		IssuedAt: jwt.NewNumericDate(now), Expiry: jwt.NewNumericDate(now.Add(5 * time.Minute)),
	}).Serialize()
}

func (a *AppleRevoker) post(ctx context.Context, path string, form url.Values, out any) error {
	base := a.BaseURL
	if base == "" {
		base = "https://appleid.apple.com"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+path, strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	hc := a.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(body, &e)
		return fmt.Errorf("%s: %d %s", path, resp.StatusCode, e.Error)
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(body, out)
}

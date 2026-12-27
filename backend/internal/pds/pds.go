// Package pds is a small client for the calls the backend makes to our own
// PDS: creating and deleting accounts (with the admin password) and managing
// group spaces and records.
package pds

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	lexutil "github.com/bluesky-social/indigo/lex/util"
)

// Client talks to one PDS.
type Client struct {
	URL           string // e.g. https://pds.bspoke.social
	AdminPassword string
	HTTP          *http.Client
}

// Session is an account session on the PDS.
type Session struct {
	DID        string `json:"did"`
	Handle     string `json:"handle"`
	AccessJwt  string `json:"accessJwt"`
	RefreshJwt string `json:"refreshJwt"`
}

// Error is an XRPC error response.
type Error struct {
	Method  string
	Status  int
	Name    string `json:"error"`
	Message string `json:"message"`
}

func (e *Error) Error() string {
	return fmt.Sprintf("%s: %d %s: %s", e.Method, e.Status, e.Name, e.Message)
}

// IsError reports whether err is an XRPC error with the given name.
func IsError(err error, name string) bool {
	var e *Error
	return errors.As(err, &e) && e.Name == name
}

// CreateAccount creates an account with a fresh single-use invite code.
func (c *Client) CreateAccount(ctx context.Context, handle, email, password string) (*Session, error) {
	var inv struct {
		Code string `json:"code"`
	}
	if err := c.call(ctx, "com.atproto.server.createInviteCode", c.adminAuth(), map[string]any{"useCount": 1}, &inv); err != nil {
		return nil, err
	}
	var s Session
	err := c.call(ctx, "com.atproto.server.createAccount", "", map[string]any{
		"handle": handle, "email": email, "password": password, "inviteCode": inv.Code,
	}, &s)
	return &s, err
}

// CreateSession signs in with a handle (or DID) and password.
func (c *Client) CreateSession(ctx context.Context, identifier, password string) (*Session, error) {
	var s Session
	err := c.call(ctx, "com.atproto.server.createSession", "", map[string]any{"identifier": identifier, "password": password}, &s)
	return &s, err
}

// CreateSpace creates a private member space owned by the session's account
// and returns its URI. It returns a SpaceAlreadyExists error if it exists.
func (c *Client) CreateSpace(ctx context.Context, s *Session, spaceType, skey string) (string, error) {
	var out struct {
		Space string `json:"space"`
	}
	err := c.call(ctx, "com.atproto.space.createSpace", bearer(s), map[string]any{
		"spaceType": spaceType, "skey": skey,
		"policy": map[string]any{"$type": "com.atproto.memberspace.policy", "publicRead": false, "publicWrite": false},
	}, &out)
	return out.Space, err
}

// PutRecord creates or replaces a record in a space, in the session's repo.
func (c *Client) PutRecord(ctx context.Context, s *Session, space, collection, rkey string, record any) error {
	return c.call(ctx, "com.atproto.space.putRecord", bearer(s), map[string]any{
		"space": space, "repo": s.DID, "collection": collection, "rkey": rkey, "record": record,
	}, nil)
}

// UploadBlob stores data in the session's repo and returns the blob, to be
// used in a record. The PDS keeps it only while a record uses it.
func (c *Client) UploadBlob(ctx context.Context, s *Session, mimeType string, data []byte) (*lexutil.LexBlob, error) {
	u, err := url.JoinPath(c.URL, "xrpc", "com.atproto.repo.uploadBlob")
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", mimeType)
	req.Header.Set("Authorization", bearer(s))
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("uploadBlob: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("uploadBlob: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		e := &Error{Method: "com.atproto.repo.uploadBlob", Status: resp.StatusCode}
		_ = json.Unmarshal(body, e)
		return nil, e
	}
	var out struct {
		Blob *lexutil.LexBlob `json:"blob"`
	}
	if err := json.Unmarshal(body, &out); err != nil || out.Blob == nil {
		return nil, fmt.Errorf("uploadBlob: unexpected answer: %w", err)
	}
	return out.Blob, nil
}

// Member is a memberspace grant.
type Member struct {
	DID   string `json:"did"`
	Read  bool   `json:"read"`
	Write bool   `json:"write"`
}

// PutMembers adds members to the space or updates their access; members not
// listed are left alone (removal is com.atproto.memberspace.removeMembers).
func (c *Client) PutMembers(ctx context.Context, s *Session, space string, members []Member) error {
	return c.call(ctx, "com.atproto.memberspace.putMembers", bearer(s), map[string]any{"space": space, "members": members}, nil)
}

// RemoveMembers removes members from the space; DIDs that aren't members
// are ignored, so it's safe to repeat.
func (c *Client) RemoveMembers(ctx context.Context, s *Session, space string, dids []string) error {
	return c.call(ctx, "com.atproto.memberspace.removeMembers", bearer(s), map[string]any{"space": space, "dids": dids}, nil)
}

// DeleteRecord deletes a record from a space, in the session's repo. A
// record that's already gone is not an error.
func (c *Client) DeleteRecord(ctx context.Context, s *Session, space, collection, rkey string) error {
	return c.call(ctx, "com.atproto.space.deleteRecord", bearer(s), map[string]any{
		"space": space, "repo": s.DID, "collection": collection, "rkey": rkey,
	}, nil)
}

// DeleteSpace deletes a space and the authority's records in it. A space
// that's already gone is not an error.
func (c *Client) DeleteSpace(ctx context.Context, s *Session, space string) error {
	err := c.call(ctx, "com.atproto.space.deleteSpace", bearer(s), map[string]any{"space": space}, nil)
	if IsError(err, "SpaceNotFound") {
		return nil
	}
	return err
}

// AccountExists reports whether did has an account on this PDS (admin).
func (c *Client) AccountExists(ctx context.Context, did string) (bool, error) {
	err := c.do(ctx, http.MethodGet, "com.atproto.admin.getAccountInfo?"+url.Values{"did": {did}}.Encode(), c.adminAuth(), nil, nil)
	if IsError(err, "NotFound") {
		return false, nil
	}
	return err == nil, err
}

// DeleteAccount deletes an account and its repo, records in spaces
// included (admin). Deleting an account that's gone already succeeds.
func (c *Client) DeleteAccount(ctx context.Context, did string) error {
	return c.call(ctx, "com.atproto.admin.deleteAccount", c.adminAuth(), map[string]any{"did": did}, nil)
}

// ListMembers returns the space's members (first page, up to 100), as its
// authority sees them.
func (c *Client) ListMembers(ctx context.Context, s *Session, space string) ([]Member, error) {
	var out struct {
		Members []Member `json:"members"`
	}
	err := c.do(ctx, http.MethodGet, "com.atproto.memberspace.listMembers?"+url.Values{"space": {space}, "limit": {"100"}}.Encode(), bearer(s), nil, &out)
	return out.Members, err
}

// GetDelegationToken returns a delegation token for the session's account
// to read space, which the sync service exchanges for a space credential.
func (c *Client) GetDelegationToken(ctx context.Context, s *Session, space string) (string, error) {
	var out struct {
		Token string `json:"token"`
	}
	err := c.do(ctx, http.MethodGet, "com.atproto.space.getDelegationToken?"+url.Values{"space": {space}}.Encode(), bearer(s), nil, &out)
	return out.Token, err
}

func (c *Client) adminAuth() string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte("admin:"+c.AdminPassword))
}

func bearer(s *Session) string { return "Bearer " + s.AccessJwt }

func (c *Client) call(ctx context.Context, method, authz string, in, out any) error {
	return c.do(ctx, http.MethodPost, method, authz, in, out)
}

// do sends an XRPC request; method may carry a query string (for GETs).
func (c *Client) do(ctx context.Context, httpMethod, method, authz string, in, out any) error {
	var body io.Reader
	if httpMethod == http.MethodPost {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	path, query, _ := strings.Cut(method, "?")
	method = path
	u, err := url.JoinPath(c.URL, "xrpc", path)
	if err != nil {
		return err
	}
	if query != "" {
		u += "?" + query
	}
	req, err := http.NewRequestWithContext(ctx, httpMethod, u, body)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if authz != "" {
		req.Header.Set("Authorization", authz)
	}
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return fmt.Errorf("%s: %w", method, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("%s: %w", method, err)
	}
	if resp.StatusCode != http.StatusOK {
		e := &Error{Method: method, Status: resp.StatusCode}
		_ = json.Unmarshal(data, e)
		e.Message = strings.TrimSpace(e.Message)
		return e
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(data, out)
}

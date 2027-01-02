package viewers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/ipfs/go-cid"
)

// ErrGone: the author's PDS says there's no such record or blob (deleted,
// or never there). Other errors mean the PDS couldn't be asked.
var ErrGone = errors.New("not on the author's PDS")

// Source reads viewer records and their HTML from authors' repos.
type Source interface {
	// Latest returns the record's current version: its CID and the record
	// as JSON.
	Latest(ctx context.Context, ref Ref) (cid.Cid, []byte, error)
	// Blob returns a blob's bytes, at most max (longer is an error).
	Blob(ctx context.Context, did syntax.DID, c cid.Cid, max int) ([]byte, error)
}

// PDSSource reads from each author's PDS, found through their DID document.
// Viewers are public records, so no credentials. HTTP should only reach
// public addresses: anyone can publish a viewer, and a DID document can name
// any host.
type PDSSource struct {
	Dir  identity.Directory
	HTTP *http.Client
}

func (p *PDSSource) endpoint(ctx context.Context, did syntax.DID) (string, error) {
	ident, err := p.Dir.LookupDID(ctx, did)
	if err != nil {
		return "", fmt.Errorf("resolving %s: %w", did, err)
	}
	ep := ident.PDSEndpoint()
	if ep == "" {
		return "", fmt.Errorf("%s has no PDS", did)
	}
	return strings.TrimSuffix(ep, "/"), nil
}

func (p *PDSSource) Latest(ctx context.Context, ref Ref) (cid.Cid, []byte, error) {
	ep, err := p.endpoint(ctx, ref.DID)
	if err != nil {
		return cid.Undef, nil, err
	}
	q := url.Values{"repo": {ref.DID.String()}, "collection": {Collection}, "rkey": {ref.RKey}}
	body, err := p.get(ctx, ep+"/xrpc/com.atproto.repo.getRecord?"+q.Encode(), maxRecordSize+4096)
	if err != nil {
		return cid.Undef, nil, err
	}
	var out struct {
		URI   string          `json:"uri"`
		CID   string          `json:"cid"`
		Value json.RawMessage `json:"value"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return cid.Undef, nil, fmt.Errorf("%w: getRecord answer: %v", ErrInvalidRecord, err)
	}
	c, err := cid.Decode(out.CID)
	if err != nil || len(out.Value) == 0 {
		return cid.Undef, nil, fmt.Errorf("%w: getRecord answer has no cid or value", ErrInvalidRecord)
	}
	return c, out.Value, nil
}

func (p *PDSSource) Blob(ctx context.Context, did syntax.DID, c cid.Cid, max int) ([]byte, error) {
	ep, err := p.endpoint(ctx, did)
	if err != nil {
		return nil, err
	}
	q := url.Values{"did": {did.String()}, "cid": {c.String()}}
	return p.get(ctx, ep+"/xrpc/com.atproto.sync.getBlob?"+q.Encode(), max)
}

// get fetches u, failing on anything but 200 or a body over max bytes. A
// "not found" XRPC error is ErrGone.
func (p *PDSSource) get(ctx context.Context, u string, max int) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	resp, err := p.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, int64(max)+1))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		var xe struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(body, &xe)
		switch {
		case resp.StatusCode == http.StatusNotFound,
			xe.Error == "RecordNotFound", xe.Error == "BlobNotFound", xe.Error == "RepoNotFound",
			xe.Error == "RepoDeactivated", xe.Error == "RepoTakendown":
			return nil, ErrGone
		}
		return nil, fmt.Errorf("PDS answered %d %s", resp.StatusCode, xe.Error)
	}
	if len(body) > max {
		return nil, fmt.Errorf("%w: answer over %d bytes", ErrInvalidRecord, max)
	}
	return body, nil
}

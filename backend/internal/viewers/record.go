package viewers

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"unicode/utf8"

	"github.com/bluesky-social/indigo/atproto/atdata"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/ipfs/go-cid"
	"github.com/multiformats/go-multihash"
	"github.com/rivo/uniseg"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// Collection is the viewer record's NSID.
const Collection = "social.bspoke.viewer"

// The lexicon's limits.
const (
	MaxHTMLSize   = 1_000_000
	maxRecordSize = 64 << 10 // far more than a manifest needs
)

// SupportedAPIVersions are the viewer API major versions this backend lets
// people install (M12-D4: the current and the previous; API v0 has no
// previous).
var SupportedAPIVersions = []int64{0}

// ChatLexicons is the only lexicon set M12 accepts (M12-D2): what every
// channel holds today.
var ChatLexicons = []string{"social.bspoke.chat.message", "social.bspoke.chat.reaction"}

var (
	// ErrInvalidRecord: the record isn't a valid social.bspoke.viewer, or
	// its CID or HTML doesn't match what was claimed.
	ErrInvalidRecord = errors.New("invalid viewer record")
	// ErrInvalidURI: not the at-uri of a viewer record.
	ErrInvalidURI = errors.New("not a viewer URI")
)

// Ref is a viewer record's place: at://<did>/social.bspoke.viewer/<rkey>.
type Ref struct {
	DID  syntax.DID
	RKey string
}

func (r Ref) URI() string { return "at://" + r.DID.String() + "/" + Collection + "/" + r.RKey }

// ParseURI accepts only a viewer record's at-uri with a DID authority (the
// form bspoke writes and stores, so one viewer has one URI).
func ParseURI(s string) (Ref, error) {
	u, err := syntax.ParseATURI(s)
	if err != nil || len(s) > 512 {
		return Ref{}, ErrInvalidURI
	}
	did, err := u.Authority().AsDID()
	if err != nil || u.Collection().String() != Collection || u.RecordKey() == "" {
		return Ref{}, ErrInvalidURI
	}
	ref := Ref{DID: did, RKey: u.RecordKey().String()}
	if ref.URI() != s {
		return Ref{}, ErrInvalidURI
	}
	return ref, nil
}

// recordCID is the CID of a record given as JSON: DAG-CBOR, SHA-256, as a
// repo stores it.
func recordCID(raw []byte) (cid.Cid, error) {
	obj, err := atdata.UnmarshalJSON(raw)
	if err != nil {
		return cid.Undef, err
	}
	b, err := atdata.MarshalCBOR(obj)
	if err != nil {
		return cid.Undef, err
	}
	return cid.Prefix{Version: 1, Codec: cid.DagCBOR, MhType: multihash.SHA2_256, MhLength: -1}.Sum(b)
}

// blobCID is the CID of a blob's bytes (raw codec, SHA-256).
func blobCID(b []byte) (cid.Cid, error) {
	return cid.Prefix{Version: 1, Codec: cid.Raw, MhType: multihash.SHA2_256, MhLength: -1}.Sum(b)
}

// parseRecord checks a record as its author's repo returned it, and that it
// is the version claimed.
func parseRecord(raw []byte, claimed cid.Cid) (*bspoke.Viewer, error) {
	if len(raw) > maxRecordSize {
		return nil, fmt.Errorf("%w: record too large", ErrInvalidRecord)
	}
	got, err := recordCID(raw)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidRecord, err)
	}
	if !got.Equals(claimed) {
		return nil, fmt.Errorf("%w: CID doesn't match the record", ErrInvalidRecord)
	}
	var v bspoke.Viewer
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidRecord, err)
	}
	if err := validate(&v); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidRecord, err)
	}
	return &v, nil
}

func validate(v *bspoke.Viewer) error {
	if v.LexiconTypeID != Collection {
		return errors.New("$type isn't " + Collection)
	}
	if err := text(v.Name, 1, 640, 64); err != nil {
		return fmt.Errorf("name: %w", err)
	}
	if v.Description != nil {
		if err := text(*v.Description, 0, 3000, 300); err != nil {
			return fmt.Errorf("description: %w", err)
		}
	}
	if len(v.Lexicons) == 0 || len(v.Lexicons) > 32 {
		return errors.New("lexicons: 1 to 32")
	}
	for _, l := range v.Lexicons {
		if l == nil {
			return errors.New("lexicons: empty entry")
		}
		if _, err := syntax.ParseNSID(l.Nsid); err != nil {
			return fmt.Errorf("lexicons: %w", err)
		}
	}
	if v.ApiVersion < 0 {
		return errors.New("apiVersion below 0")
	}
	if v.Source != nil {
		u, err := url.Parse(*v.Source)
		if err != nil || len(*v.Source) > 2048 || u.Scheme == "" {
			return errors.New("source isn't a URI")
		}
	}
	if v.Html == nil || v.Html.MimeType != "text/html" || v.Html.Size <= 0 || v.Html.Size > MaxHTMLSize {
		return errors.New("html: a text/html blob of at most 1,000,000 bytes")
	}
	if _, err := syntax.ParseDatetime(v.CreatedAt); err != nil {
		return fmt.Errorf("createdAt: %w", err)
	}
	return nil
}

func text(s string, minBytes, maxBytes, maxGraphemes int) error {
	if len(s) < minBytes || len(s) > maxBytes || !utf8.ValidString(s) || uniseg.GraphemeClusterCount(s) > maxGraphemes {
		return errors.New("too long, too short, or not UTF-8")
	}
	return nil
}

// Supported says whether bspoke can run a viewer version today: an API
// version it supports, chat's lexicon set (M12-D2), and no capabilities, as
// none exist in API v0. Capabilities are read from the record as written:
// the generated type keeps none, so an unknown one would vanish and the
// viewer would be installed without the consent it needs.
func Supported(raw []byte) bool {
	var v struct {
		ApiVersion   int64                      `json:"apiVersion"`
		Lexicons     []struct{ Nsid string }    `json:"lexicons"`
		Capabilities map[string]json.RawMessage `json:"capabilities"`
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	if err := d.Decode(&v); err != nil {
		return false
	}
	if !slices.Contains(SupportedAPIVersions, v.ApiVersion) || len(v.Capabilities) > 0 {
		return false
	}
	var got []string
	for _, l := range v.Lexicons {
		if !slices.Contains(got, l.Nsid) {
			got = append(got, l.Nsid)
		}
	}
	slices.Sort(got)
	want := slices.Clone(ChatLexicons)
	slices.Sort(want)
	return slices.Equal(got, want)
}

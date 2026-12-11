// Command blobspike is the M6 S1 spike (throwaway): an image sent into a
// group's space, then read back the way the backend would, with a space
// credential. It runs against production with the test accounts:
//
//	source ~/.config/bspoke/test-accounts.env
//	go run ./cmd/blobspike -space at:space/<group authority>/social.bspoke.group/main
//
// The writer (S1A_*) must be a member of the space; the outsider (S1B_*) must
// not be. Nothing secret is printed.
package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/bluesky-social/indigo/atproto/atcrypto"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/spaces"
	"github.com/ipfs/go-cid"
)

const (
	pdsURL     = "https://pds.bspoke.social"
	collection = "social.bspoke.chat.message"
)

func main() {
	spaceFlag := flag.String("space", "", "space URI (at:space/...)")
	keep := flag.Bool("keep", false, "leave the message in place (skip the delete step)")
	flag.Parse()
	ref, err := syntax.ParseSpaceRef(*spaceFlag)
	if err != nil {
		log.Fatalf("-space: %v", err)
	}
	ctx := context.Background()

	writer := signIn(ctx, os.Getenv("S1A_HANDLE"), os.Getenv("S1A_PASSWORD"))
	outsider := signIn(ctx, os.Getenv("S1B_HANDLE"), os.Getenv("S1B_PASSWORD"))
	step("signed in", "writer and outsider")

	// 1. Send: upload, then a message whose imageEmbed points at the blob.
	img := testJPEG()
	blob := writer.uploadBlob(ctx, img, "image/jpeg")
	blobCID, err := cid.Decode(blob.Ref.Link)
	must(err)
	step("uploadBlob", fmt.Sprintf("%d bytes, %s", blob.Size, blob.MimeType))

	rkey := syntax.NewTIDNow(0).String()
	record := map[string]any{
		"$type":     collection,
		"text":      "M6 S1 blob spike",
		"topic":     "general",
		"createdAt": time.Now().UTC().Format(time.RFC3339Nano),
		"embeds": []any{map[string]any{
			"$type": collection + "#imageEmbed",
			"image": map[string]any{"$type": "blob", "ref": map[string]string{"$link": blob.Ref.Link}, "mimeType": blob.MimeType, "size": blob.Size},
			"alt":   "A test pattern",
		}},
	}
	var created struct{ URI, CID string }
	status, body := writer.xrpc(ctx, "POST", "com.atproto.space.createRecord", nil, map[string]any{
		"space": ref.String(), "repo": writer.DID, "collection": collection, "rkey": rkey, "record": record,
	})
	if status != 200 {
		log.Fatalf("createRecord: %d %s", status, body)
	}
	must(json.Unmarshal(body, &created))
	step("createRecord", "accepted, rkey "+rkey)

	// 2a. Read as the writer's own account (bearer token, own repo).
	q := url.Values{"space": {ref.String()}, "repo": {writer.DID}, "cid": {blobCID.String()}}
	status, got := writer.xrpc(ctx, "GET", "com.atproto.space.getBlob", q, nil)
	check("getBlob as the writer (bearer)", status == 200 && bytes.Equal(got, img), status, got)

	// 2b. Read with a space credential, as the backend would.
	t0 := time.Now()
	cred, err := writer.credential(ctx, ref)
	if err != nil {
		log.Fatalf("credential exchange: %v", err)
	}
	step("credential exchange", fmt.Sprintf("%s (token %d bytes)", time.Since(t0).Round(time.Millisecond), len(cred.Token())))
	step("credential claims", claims(cred.Token()))
	client := spaces.NewClient(spaces.ClientOptions{})
	repo := client.Space(ref, cred).Repo(syntax.DID(writer.DID))
	got, err = readBlob(ctx, repo, blobCID)
	check("getBlob with a space credential", err == nil && bytes.Equal(got, img), 0, []byte(fmt.Sprint(err)))

	// 3a. A blob this space's records don't reference.
	stray := writer.uploadBlob(ctx, append(testJPEG(), 0), "image/jpeg")
	strayCID, err := cid.Decode(stray.Ref.Link)
	must(err)
	_, err = readBlob(ctx, repo, strayCID)
	check("getBlob for an unreferenced blob is refused", isXRPC(err, "BlobNotFound"), 0, []byte(fmt.Sprint(err)))

	// 3b. The outsider can't get a credential, nor read the writer's repo.
	_, err = outsider.credential(ctx, ref)
	check("credential exchange as a non-member is refused", err != nil, 0, []byte(fmt.Sprint(err)))
	status, body = outsider.xrpc(ctx, "GET", "com.atproto.space.getBlob", q, nil)
	check("getBlob as a non-member (bearer) is refused", status != 200, status, body)

	// 3c. listBlobs on the writer's repo in the space.
	status, body = writer.xrpc(ctx, "GET", "com.atproto.space.listBlobs", url.Values{"space": {ref.String()}, "repo": {writer.DID}}, nil)
	step("listBlobs as the writer", fmt.Sprintf("%d %s", status, trim(body)))

	if *keep {
		step("kept", "message left in place: "+created.URI)
		return
	}

	// 4. Delete the message; the blob should go with it.
	status, body = writer.xrpc(ctx, "POST", "com.atproto.space.deleteRecord", nil, map[string]any{
		"space": ref.String(), "repo": writer.DID, "collection": collection, "rkey": rkey,
	})
	if status != 200 {
		log.Fatalf("deleteRecord: %d %s", status, body)
	}
	step("deleteRecord", "ok")
	_, err = readBlob(ctx, repo, blobCID)
	check("getBlob with a credential after the delete is refused", isXRPC(err, "BlobNotFound"), 0, []byte(fmt.Sprint(err)))
	status, body = writer.xrpc(ctx, "GET", "com.atproto.space.getBlob", q, nil)
	check("getBlob as the writer after the delete is refused", status != 200, status, body)
	status, body = writer.xrpc(ctx, "GET", "com.atproto.space.listBlobs", url.Values{"space": {ref.String()}, "repo": {writer.DID}}, nil)
	step("listBlobs after the delete", fmt.Sprintf("%d %s", status, trim(body)))
	// The repo's own copy: is the blob still stored for the account?
	status, _ = writer.xrpc(ctx, "GET", "com.atproto.sync.getBlob", url.Values{"did": {writer.DID}, "cid": {blobCID.String()}}, nil)
	step("sync.getBlob after the delete (public repo path)", fmt.Sprint(status))
}

type session struct {
	DID, AccessJwt string
}

type blobRef struct {
	Ref struct {
		Link string `json:"$link"`
	} `json:"ref"`
	MimeType string `json:"mimeType"`
	Size     int    `json:"size"`
}

func signIn(ctx context.Context, handle, password string) *session {
	if handle == "" || password == "" {
		log.Fatal("source ~/.config/bspoke/test-accounts.env first")
	}
	s := &session{}
	status, body := s.xrpc(ctx, "POST", "com.atproto.server.createSession", nil, map[string]string{"identifier": handle, "password": password})
	if status != 200 {
		log.Fatalf("createSession: %d", status)
	}
	must(json.Unmarshal(body, s))
	return s
}

func (s *session) uploadBlob(ctx context.Context, data []byte, mime string) blobRef {
	req, err := http.NewRequestWithContext(ctx, "POST", pdsURL+"/xrpc/com.atproto.repo.uploadBlob", bytes.NewReader(data))
	must(err)
	req.Header.Set("Authorization", "Bearer "+s.AccessJwt)
	req.Header.Set("Content-Type", mime)
	status, body := do(req)
	if status != 200 {
		log.Fatalf("uploadBlob: %d %s", status, body)
	}
	var out struct{ Blob blobRef }
	must(json.Unmarshal(body, &out))
	return out.Blob
}

// credential gets a delegation token from the account's own PDS and exchanges
// it at the space's authority for a credential bound to a fresh P-256 key.
func (s *session) credential(ctx context.Context, ref syntax.SpaceRef) (*spaces.Credential, error) {
	status, body := s.xrpc(ctx, "GET", "com.atproto.space.getDelegationToken", url.Values{"space": {ref.String()}}, nil)
	if status != 200 {
		return nil, fmt.Errorf("getDelegationToken: %d %s", status, body)
	}
	var out struct{ Token string }
	must(json.Unmarshal(body, &out))
	key, err := atcrypto.GeneratePrivateKeyP256()
	must(err)
	return spaces.NewClient(spaces.ClientOptions{}).ExchangeCredential(ctx, ref, out.Token, key, spaces.CredentialExchangeOptions{})
}

func (s *session) xrpc(ctx context.Context, method, nsid string, q url.Values, in any) (int, []byte) {
	u := pdsURL + "/xrpc/" + nsid
	if q != nil {
		u += "?" + q.Encode()
	}
	var rd io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		must(err)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	must(err)
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if s.AccessJwt != "" {
		req.Header.Set("Authorization", "Bearer "+s.AccessJwt)
	}
	return do(req)
}

func do(req *http.Request) (int, []byte) {
	res, err := http.DefaultClient.Do(req)
	must(err)
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	must(err)
	return res.StatusCode, b
}

func readBlob(ctx context.Context, repo *spaces.Repo, c cid.Cid) ([]byte, error) {
	rc, err := repo.GetBlob(ctx, c)
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}

func isXRPC(err error, name string) bool {
	return err != nil && bytes.Contains([]byte(err.Error()), []byte(name))
}

// claims describes a token's lifetime and claim names, never its values.
func claims(token string) string {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "not a JWT"
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	must(err)
	var c map[string]any
	must(json.Unmarshal(raw, &c))
	names := make([]string, 0, len(c))
	for k := range c {
		names = append(names, k)
	}
	sort.Strings(names)
	exp, _ := c["exp"].(float64)
	iat, _ := c["iat"].(float64)
	return fmt.Sprintf("lifetime %s, claims %v", time.Duration(exp-iat)*time.Second, names)
}

func testJPEG() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 64, 48))
	for y := 0; y < 48; y++ {
		for x := 0; x < 64; x++ {
			img.Set(x, y, color.RGBA{uint8(x * 4), uint8(y * 5), 160, 255})
		}
	}
	var buf bytes.Buffer
	must(jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}))
	return buf.Bytes()
}

func step(name, detail string) { fmt.Printf("  %-55s %s\n", name, detail) }

func check(name string, ok bool, status int, body []byte) {
	mark := "PASS"
	if !ok {
		mark = "FAIL"
	}
	detail := trim(body)
	if ok && status == 200 {
		detail = ""
	}
	if status != 0 {
		detail = fmt.Sprintf("%d %s", status, detail)
	}
	fmt.Printf("%s %-55s %s\n", mark, name, detail)
}

func trim(b []byte) string {
	if len(b) > 200 || !json.Valid(b) && len(b) > 0 && b[0] > 127 {
		if len(b) > 200 {
			return string(b[:200]) + "…"
		}
		return fmt.Sprintf("(%d bytes)", len(b))
	}
	return string(b)
}

func must(err error) {
	if err != nil && !errors.Is(err, io.EOF) {
		log.Fatal(err)
	}
}

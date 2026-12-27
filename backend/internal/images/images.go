// Package images serves the images in chat messages (M8 T3, M6-D1 (b)):
// social.bspoke.chat.getImage checks that the caller may see the message,
// then streams the image from its author's PDS with the space's credential.
// The PDS keeps serving a taken-down message's image, so this check is what
// hides it.
package images

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/ipfs/go-cid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/indexer"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
)

const (
	// maxImageSize is the lexicon's limit; a PDS answer longer than that is
	// cut off.
	maxImageSize = 2_000_000
	// cacheControl: the bytes behind a CID never change, but a takedown
	// must stop new loads, so phones cache privately and not for long.
	cacheControl = "private, max-age=86400"
)

// The image types the app sends, served as themselves. Anything else in a
// record (an SVG, say) isn't served.
var servable = []string{"image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif", "image/avif"}

// Blobs reads a blob from a repo in a space (the indexer, with the space's
// credential).
type Blobs interface {
	Blob(ctx context.Context, space string, author syntax.DID, c cid.Cid) (io.ReadCloser, error)
}

// Service answers getImage.
type Service struct {
	DB *pgxpool.Pool
	// Blobs is nil when the indexer isn't running; getImage then fails.
	Blobs Blobs
	// Moderators (the developer) may see images in any group, to act on
	// reports (M5).
	Moderators []string
}

// ErrNotFound covers every reason an image isn't shown: no such message or
// image, a deleted or taken-down message, or a caller who can't read it.
var ErrNotFound = errors.New("image not found")

// image is what the database says about one image.
type image struct {
	space, author, mime string
}

// Lookup checks that caller may see the image cid in message and returns
// where it lives.
func (s *Service) lookup(ctx context.Context, caller syntax.DID, message string, c cid.Cid) (image, error) {
	var img image
	var raw []byte
	var member bool
	err := s.DB.QueryRow(ctx, `
		SELECT m.space, m.author_did, m.images,
		       EXISTS (SELECT 1 FROM group_members gm JOIN groups g ON g.id = gm.group_id
		               WHERE g.space_uri = m.space AND gm.did = $2 AND gm.left_at IS NULL)
		FROM messages m
		WHERE m.uri = $1 AND m.deleted_at IS NULL AND m.taken_down_at IS NULL`, message, caller.String()).
		Scan(&img.space, &img.author, &raw, &member)
	if errors.Is(err, pgx.ErrNoRows) {
		return img, ErrNotFound
	}
	if err != nil {
		return img, err
	}
	if !member && !slices.Contains(s.Moderators, caller.String()) {
		return img, ErrNotFound
	}
	var stored []struct {
		CID      string `json:"cid"`
		MimeType string `json:"mimeType"`
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &stored); err != nil {
			return img, err
		}
	}
	for _, st := range stored {
		if st.CID == c.String() && slices.Contains(servable, st.MimeType) {
			img.mime = st.MimeType
			return img, nil
		}
	}
	return img, ErrNotFound
}

// Register adds getImage (service auth).
func (s *Service) Register(handle func(httpMethod, nsid string, h http.Handler)) {
	handle(http.MethodGet, "social.bspoke.chat.getImage", http.HandlerFunc(s.getImage))
}

func (s *Service) getImage(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	message := q.Get("message")
	c, err := cid.Decode(q.Get("cid"))
	if message == "" || len(message) > 2048 || err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "message and a valid cid are required")
		return
	}
	caller, _ := serviceauth.DID(ctx)
	img, err := s.lookup(ctx, caller, message, c)
	switch {
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusNotFound, "ImageNotFound", "no such image")
		return
	case err != nil:
		slog.ErrorContext(ctx, "getImage: lookup", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't load the image")
		return
	case s.Blobs == nil:
		writeError(w, http.StatusServiceUnavailable, "Unavailable", "images can't be loaded right now")
		return
	}
	author, err := syntax.ParseDID(img.author)
	if err != nil {
		writeError(w, http.StatusNotFound, "ImageNotFound", "no such image")
		return
	}
	rc, err := s.Blobs.Blob(ctx, img.space, author, c)
	switch {
	case errors.Is(err, indexer.ErrBlobNotFound):
		writeError(w, http.StatusNotFound, "ImageNotFound", "no such image")
		return
	case err != nil:
		slog.WarnContext(ctx, "getImage: reading the blob", "space", img.space, "err", err)
		writeError(w, http.StatusBadGateway, "UpstreamFailure", "couldn't load the image")
		return
	}
	defer rc.Close()
	h := w.Header()
	h.Set("Content-Type", img.mime)
	h.Set("Cache-Control", cacheControl)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.WriteHeader(http.StatusOK)
	if _, err := io.Copy(w, io.LimitReader(rc, maxImageSize)); err != nil && ctx.Err() == nil {
		slog.WarnContext(ctx, "getImage: streaming", "err", err)
	}
}

func writeError(w http.ResponseWriter, code int, name, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": name, "message": msg})
}

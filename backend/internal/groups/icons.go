package groups

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg" // DecodeConfig
	_ "image/png"
	"io"
	"log/slog"
	"net/http"
	"slices"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/ipfs/go-cid"
	"github.com/jackc/pgx/v5"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

const (
	// maxIconSize is the profile lexicon's limit for icon.
	maxIconSize = 1_000_000
	// maxIconSide bounds a PNG's or JPEG's sides; apps send 512 px.
	maxIconSide = 2048
	// iconCache: the bytes behind a CID never change; a new icon is a new CID.
	iconCache = "private, max-age=604800"
)

// The icon types the profile lexicon accepts.
var iconTypes = []string{"image/png", "image/jpeg", "image/webp"}

// ErrIconNotFound covers every reason getIcon has nothing: no such group,
// a caller who can't see it, or a CID that isn't its icon.
var ErrIconNotFound = errors.New("icon not found")

// ErrInvalidImage is an icon that isn't a PNG, JPEG or WebP within limits.
var ErrInvalidImage = errors.New("invalid image")

// Blobs reads a blob from a repo in a space (the indexer, with the space's
// credential). A missing blob is ErrIconNotFound.
type Blobs interface {
	Blob(ctx context.Context, space string, author syntax.DID, c cid.Cid) (io.ReadCloser, error)
}

// IconType checks an icon's bytes and returns its MIME type, from the bytes
// themselves rather than what the caller says.
func IconType(data []byte) (string, error) {
	if len(data) == 0 || len(data) > maxIconSize {
		return "", fmt.Errorf("%w: an icon must be at most 1 MB", ErrInvalidImage)
	}
	mime := http.DetectContentType(data)
	if !slices.Contains(iconTypes, mime) {
		return "", fmt.Errorf("%w: an icon must be a PNG, JPEG or WebP image", ErrInvalidImage)
	}
	if mime != "image/webp" { // no WebP decoder in the standard library
		cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > maxIconSide || cfg.Height > maxIconSide {
			return "", fmt.Errorf("%w: unreadable, or larger than %d px", ErrInvalidImage, maxIconSide)
		}
	}
	return mime, nil
}

// ownedGroup is caller's group at space, which only its owner may change.
func (s *Service) ownedGroup(ctx context.Context, caller syntax.DID, space string) (*row, error) {
	g, err := s.memberGroup(ctx, caller, space)
	if err != nil {
		return nil, err
	}
	if g.owner != caller.String() {
		return nil, ErrNotOwner
	}
	return g, nil
}

// SetIcon makes data the group's icon: uploaded as the group's account, then
// put in its profile record, then on its row. Safe to retry.
func (s *Service) SetIcon(ctx context.Context, caller syntax.DID, space string, data []byte) (*bspoke.GroupDefs_GroupView, error) {
	mime, err := IconType(data)
	if err != nil {
		return nil, err
	}
	g, err := s.ownedGroup(ctx, caller, space)
	if err != nil {
		return nil, err
	}
	sess, err := s.accountSession(ctx, g)
	if err != nil {
		return nil, fmt.Errorf("group account sign-in: %w", err)
	}
	blob, err := s.PDS.UploadBlob(ctx, sess, mime, data)
	if err != nil {
		return nil, fmt.Errorf("upload: %w", err)
	}
	g.icon = &icon{cid: cid.Cid(blob.Ref).String(), mime: mime, size: blob.Size}
	parent, err := s.writeProfile(ctx, sess, g, false)
	if err != nil {
		return nil, err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE groups SET icon_cid = $2, icon_mime = $3, icon_size = $4 WHERE id = $1`,
		g.id, g.icon.cid, g.icon.mime, g.icon.size); err != nil {
		return nil, err
	}
	return s.ownerView(ctx, g, parent)
}

// DeleteIcon removes the group's icon from its profile record and row. The
// PDS drops the blob once no record uses it. Safe to retry.
func (s *Service) DeleteIcon(ctx context.Context, caller syntax.DID, space string) (*bspoke.GroupDefs_GroupView, error) {
	g, err := s.ownedGroup(ctx, caller, space)
	if err != nil {
		return nil, err
	}
	sess, err := s.accountSession(ctx, g)
	if err != nil {
		return nil, fmt.Errorf("group account sign-in: %w", err)
	}
	g.icon = nil
	parent, err := s.writeProfile(ctx, sess, g, false)
	if err != nil {
		return nil, err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE groups SET icon_cid = NULL, icon_mime = NULL, icon_size = NULL WHERE id = $1`, g.id); err != nil {
		return nil, err
	}
	return s.ownerView(ctx, g, parent)
}

// iconFor returns the group at space if caller may see it (a member, or a
// member of the parent of a listed subgroup) and c is its icon.
func (s *Service) iconFor(ctx context.Context, caller syntax.DID, space string, c cid.Cid) (*row, error) {
	var g row
	err := scanRow(s.DB.QueryRow(ctx, `
		SELECT `+prefixed("g")+` FROM groups g
		WHERE g.space_uri = $1 AND g.status = 'ready' AND (
		      EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.did = $2 AND m.left_at IS NULL)
		   OR (NOT g.secret AND EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.parent_id AND m.did = $2 AND m.left_at IS NULL)))`,
		space, caller.String()), &g)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrIconNotFound
	}
	if err != nil {
		return nil, err
	}
	if g.icon == nil || g.icon.cid != c.String() || g.authority == nil {
		return nil, ErrIconNotFound
	}
	return &g, nil
}

func (s *Service) putIcon(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxIconSize))
	if err != nil {
		writeError(w, http.StatusBadRequest, "InvalidImage", "an icon must be at most 1 MB")
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	space := r.URL.Query().Get("space")
	v, err := s.SetIcon(r.Context(), caller, space, data)
	s.writeIconResult(w, r, "putIcon", space, caller, v, err)
}

func (s *Service) deleteIcon(w http.ResponseWriter, r *http.Request) {
	var in bspoke.GroupDeleteIcon_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "request body must be JSON")
		return
	}
	caller, _ := serviceauth.DID(r.Context())
	v, err := s.DeleteIcon(r.Context(), caller, in.Space)
	s.writeIconResult(w, r, "deleteIcon", in.Space, caller, v, err)
}

func (s *Service) writeIconResult(w http.ResponseWriter, r *http.Request, method, space string, caller syntax.DID, v *bspoke.GroupDefs_GroupView, err error) {
	switch {
	case errors.Is(err, ErrInvalidImage):
		writeError(w, http.StatusBadRequest, "InvalidImage", err.Error())
	case errors.Is(err, ErrGroupNotFound):
		writeError(w, http.StatusNotFound, "GroupNotFound", err.Error())
	case errors.Is(err, ErrNotOwner):
		writeError(w, http.StatusForbidden, "NotGroupOwner", "only the group's owner can change it")
	case err != nil:
		slog.ErrorContext(r.Context(), method+" failed", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't save the icon; try again")
	default:
		slog.InfoContext(r.Context(), method, "group", space, "by", caller)
		writeJSON(w, http.StatusOK, v)
	}
}

func (s *Service) getIcon(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	c, err := cid.Decode(q.Get("cid"))
	if q.Get("space") == "" || err != nil {
		writeError(w, http.StatusBadRequest, "InvalidRequest", "space and a valid cid are required")
		return
	}
	caller, _ := serviceauth.DID(ctx)
	g, err := s.iconFor(ctx, caller, q.Get("space"), c)
	switch {
	case errors.Is(err, ErrIconNotFound):
		writeError(w, http.StatusNotFound, "IconNotFound", "no such icon")
		return
	case err != nil:
		slog.ErrorContext(ctx, "getIcon: lookup", "err", err)
		writeError(w, http.StatusInternalServerError, "InternalServerError", "couldn't load the icon")
		return
	case s.Blobs == nil:
		writeError(w, http.StatusServiceUnavailable, "Unavailable", "icons can't be loaded right now")
		return
	}
	author, err := syntax.ParseDID(*g.authority)
	if err != nil {
		writeError(w, http.StatusNotFound, "IconNotFound", "no such icon")
		return
	}
	rc, err := s.Blobs.Blob(ctx, *g.space, author, c)
	switch {
	case errors.Is(err, ErrIconNotFound):
		writeError(w, http.StatusNotFound, "IconNotFound", "no such icon")
		return
	case err != nil:
		slog.WarnContext(ctx, "getIcon: reading the blob", "space", *g.space, "err", err)
		writeError(w, http.StatusBadGateway, "UpstreamFailure", "couldn't load the icon")
		return
	}
	defer rc.Close()
	h := w.Header()
	h.Set("Content-Type", g.icon.mime)
	h.Set("Cache-Control", iconCache)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.WriteHeader(http.StatusOK)
	if _, err := io.Copy(w, io.LimitReader(rc, maxIconSize)); err != nil && ctx.Err() == nil {
		slog.WarnContext(ctx, "getIcon: streaming", "err", err)
	}
}

// Package viewerchoices keeps which viewer each account chose for each
// channel (M11-D1): private to the account, synced to all its devices. No
// row means the default viewer.
package viewerchoices

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/backend/internal/viewers"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// MaxChoices is the most one account keeps (the lexicon says so too).
const MaxChoices = 1000

var (
	ErrInvalid = errors.New("invalid channel")
	ErrViewer  = errors.New("invalid viewer")
	ErrTooMany = errors.New("too many choices")
	// ErrNotInstalled: an installed viewer's at-uri the account hasn't installed.
	ErrNotInstalled = errors.New("viewer not installed")
	viewerID        = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,127}$`)
	maxTopicLen     = 64
)

type Service struct {
	DB *pgxpool.Pool
}

type Choice struct {
	Space, Topic, Viewer string
	UpdatedAt            time.Time
}

// List returns the account's choices, most recently changed first.
func (s *Service) List(ctx context.Context, did string) ([]Choice, error) {
	rows, err := s.DB.Query(ctx, `SELECT space, topic, viewer, updated_at FROM viewer_choices WHERE did = $1 ORDER BY updated_at DESC`, did)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Choice
	for rows.Next() {
		var c Choice
		if err := rows.Scan(&c.Space, &c.Topic, &c.Viewer, &c.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// Put sets the account's viewer for a channel, or clears it when viewer is "".
func (s *Service) Put(ctx context.Context, did, space, topic, viewer string) error {
	if _, err := syntax.ParseSpaceRef(space); err != nil || topic == "" || len(topic) > maxTopicLen {
		return ErrInvalid
	}
	if viewer == "" {
		_, err := s.DB.Exec(ctx, `DELETE FROM viewer_choices WHERE did = $1 AND space = $2 AND topic = $3`, did, space, topic)
		return err
	}
	// A built-in viewer's ID, or an installed viewer's at-uri (M12-D3).
	if strings.HasPrefix(viewer, "at://") {
		if _, err := viewers.ParseURI(viewer); err != nil {
			return ErrViewer
		}
		var installed bool
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM viewer_installs WHERE did = $1 AND uri = $2)`, did, viewer).Scan(&installed); err != nil {
			return err
		}
		if !installed {
			return ErrNotInstalled
		}
	} else if !viewerID.MatchString(viewer) {
		return ErrViewer
	}
	// Changing one already kept never counts against the limit.
	tag, err := s.DB.Exec(ctx, `
		INSERT INTO viewer_choices (did, space, topic, viewer)
		SELECT $1, $2, $3, $4
		WHERE EXISTS (SELECT 1 FROM viewer_choices WHERE did = $1 AND space = $2 AND topic = $3)
		   OR (SELECT count(*) FROM viewer_choices WHERE did = $1) < $5
		ON CONFLICT (did, space, topic) DO UPDATE SET viewer = EXCLUDED.viewer, updated_at = now()`,
		did, space, topic, viewer, MaxChoices)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrTooMany
	}
	return err
}

// Register adds social.bspoke.actor.getViewerChoices and putViewerChoice (service auth).
func (s *Service) Register(handle func(httpMethod, nsid string, h http.Handler)) {
	handle(http.MethodGet, "social.bspoke.actor.getViewerChoices", http.HandlerFunc(s.getViewerChoices))
	handle(http.MethodPost, "social.bspoke.actor.putViewerChoice", http.HandlerFunc(s.putViewerChoice))
}

func (s *Service) getViewerChoices(w http.ResponseWriter, r *http.Request) {
	caller, _ := serviceauth.DID(r.Context())
	list, err := s.List(r.Context(), caller.String())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "InternalServerError"})
		return
	}
	out := bspoke.ActorGetViewerChoices_Output{Choices: []*bspoke.ActorDefs_ViewerChoice{}}
	for _, c := range list {
		out.Choices = append(out.Choices, &bspoke.ActorDefs_ViewerChoice{
			Space: c.Space, Topic: c.Topic, Viewer: c.Viewer, UpdatedAt: c.UpdatedAt.UTC().Format(time.RFC3339Nano),
		})
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) putViewerChoice(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ActorPutViewerChoice_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "InvalidRequest", "message": "request body must be JSON"})
		return
	}
	viewer := ""
	if in.Viewer != nil {
		viewer = *in.Viewer
	}
	caller, _ := serviceauth.DID(r.Context())
	switch err := s.Put(r.Context(), caller.String(), in.Space, in.Topic, viewer); {
	case errors.Is(err, ErrInvalid):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "InvalidRequest", "message": "space must be a space and topic a slug"})
	case errors.Is(err, ErrViewer):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "InvalidViewer", "message": "a built-in ID (lowercase letters, digits and hyphens, at most 128 characters) or a social.bspoke.viewer at-uri"})
	case errors.Is(err, ErrNotInstalled):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "ViewerNotInstalled"})
	case errors.Is(err, ErrTooMany):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "TooManyChoices"})
	case err != nil:
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "InternalServerError"})
	default:
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

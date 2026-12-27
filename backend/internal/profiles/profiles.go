// Package profiles keeps each account's alias (M8-D5): one display name,
// shown instead of its handle in every group it's in.
package profiles

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rivo/uniseg"

	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

// ErrInvalid is a display name the lexicon or D5 doesn't allow.
var ErrInvalid = errors.New("invalid display name")

type Service struct {
	DB *pgxpool.Pool
}

// Normalize trims a display name and checks it: at most 64 characters (640
// bytes), one line, no control or invisible formatting characters other
// than the joiners emoji need. "" means none.
func Normalize(name string) (string, error) {
	name = strings.TrimSpace(name)
	if len(name) > 640 || uniseg.GraphemeClusterCount(name) > 64 {
		return "", fmt.Errorf("%w: longer than 64 characters", ErrInvalid)
	}
	for _, r := range name {
		if r == '‍' || r == '️' {
			continue // emoji sequences
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || r == ' ' || r == ' ' {
			return "", fmt.Errorf("%w: line breaks and control characters aren't allowed", ErrInvalid)
		}
	}
	return name, nil
}

// Get returns the account's display name, or "".
func (s *Service) Get(ctx context.Context, did string) (string, error) {
	var name string
	err := s.DB.QueryRow(ctx, `SELECT display_name FROM profiles WHERE did = $1`, did).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return name, err
}

// Put sets the account's display name, or clears it when it's empty, and
// returns it normalized.
func (s *Service) Put(ctx context.Context, did, name string) (string, error) {
	name, err := Normalize(name)
	if err != nil {
		return "", err
	}
	if name == "" {
		_, err = s.DB.Exec(ctx, `DELETE FROM profiles WHERE did = $1`, did)
		return "", err
	}
	_, err = s.DB.Exec(ctx, `
		INSERT INTO profiles (did, display_name) VALUES ($1, $2)
		ON CONFLICT (did) DO UPDATE SET display_name = EXCLUDED.display_name, updated_at = now()`, did, name)
	return name, err
}

// Names returns the display names of the given accounts that have one.
func (s *Service) Names(ctx context.Context, dids []string) (map[string]string, error) {
	out := map[string]string{}
	if s == nil || len(dids) == 0 {
		return out, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT did, display_name FROM profiles WHERE did = ANY($1)`, dids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var did, name string
		if err := rows.Scan(&did, &name); err != nil {
			return nil, err
		}
		out[did] = name
	}
	return out, rows.Err()
}

// Name returns one account's display name, or "" (also on error: a name is
// never worth failing a request for).
func (s *Service) Name(ctx context.Context, did string) string {
	if s == nil {
		return ""
	}
	name, _ := s.Get(ctx, did)
	return name
}

// Register adds social.bspoke.chat.getProfile and putProfile (service auth).
func (s *Service) Register(handle func(httpMethod, nsid string, h http.Handler)) {
	handle(http.MethodGet, "social.bspoke.chat.getProfile", http.HandlerFunc(s.getProfile))
	handle(http.MethodPost, "social.bspoke.chat.putProfile", http.HandlerFunc(s.putProfile))
}

func (s *Service) getProfile(w http.ResponseWriter, r *http.Request) {
	caller, _ := serviceauth.DID(r.Context())
	name, err := s.Get(r.Context(), caller.String())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "InternalServerError"})
		return
	}
	writeJSON(w, http.StatusOK, bspoke.ChatGetProfile_Output{DisplayName: optional(name)})
}

func (s *Service) putProfile(w http.ResponseWriter, r *http.Request) {
	var in bspoke.ChatPutProfile_Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "InvalidRequest", "message": "request body must be JSON"})
		return
	}
	name := ""
	if in.DisplayName != nil {
		name = *in.DisplayName
	}
	caller, _ := serviceauth.DID(r.Context())
	name, err := s.Put(r.Context(), caller.String(), name)
	switch {
	case errors.Is(err, ErrInvalid):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "InvalidDisplayName", "message": err.Error()})
		return
	case err != nil:
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "InternalServerError"})
		return
	}
	writeJSON(w, http.StatusOK, bspoke.ChatPutProfile_Output{DisplayName: optional(name)})
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

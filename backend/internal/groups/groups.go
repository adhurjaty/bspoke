// Package groups creates and lists bspoke groups.
//
// Each top-level group gets its own account on our PDS (the space authority),
// which the backend runs: its password is derived from a server secret, so
// nothing per-group is stored and any backend instance can sign in as it.
package groups

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rivo/uniseg"

	"github.com/adhurjaty/bspoke/backend/internal/pds"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

const (
	spaceType      = "social.bspoke.group"
	mainSpaceKey   = "main" // a top-level group's space; subgroups get their own keys
	profileNSID    = "social.bspoke.group.profile"
	memberNSID     = "social.bspoke.group.member"
	datetimeLayout = "2006-01-02T15:04:05.000Z"
)

// ErrInvalid wraps input errors (the handler returns 400 InvalidRequest).
var ErrInvalid = errors.New("invalid request")

// ErrCreationNotAllowed: the caller belongs to no group and isn't a listed creator.
var ErrCreationNotAllowed = errors.New("only members of a group can create groups")

// PDS is the subset of the PDS client the service uses.
type PDS interface {
	CreateAccount(ctx context.Context, handle, email, password string) (*pds.Session, error)
	CreateSession(ctx context.Context, identifier, password string) (*pds.Session, error)
	CreateSpace(ctx context.Context, s *pds.Session, spaceType, skey string) (string, error)
	PutRecord(ctx context.Context, s *pds.Session, space, collection, rkey string, record any) error
	PutMembers(ctx context.Context, s *pds.Session, space string, members []pds.Member) error
	RemoveMembers(ctx context.Context, s *pds.Session, space string, dids []string) error
	DeleteRecord(ctx context.Context, s *pds.Session, space, collection, rkey string) error
}

// Handles resolves members' DIDs to handles for the member list; "" when a
// handle doesn't verify.
type Handles interface {
	Handle(ctx context.Context, did syntax.DID) string
}

// Service creates and lists groups.
type Service struct {
	DB           *pgxpool.Pool
	PDS          PDS
	Secret       []byte // derives group account passwords; never rotate without migrating them
	HandleDomain string // group accounts are g-<id>.<HandleDomain>
	EmailDomain  string // placeholder emails g-<id>@<EmailDomain>
	// InviteBaseURL prefixes invite codes, e.g. "https://bspoke.social/i/".
	InviteBaseURL string
	// WebOrigins may call getInvitePreview from a browser (CORS).
	WebOrigins []string
	// PreviewLimit wraps getInvitePreview (per-IP rate limiting); nil for none.
	PreviewLimit func(http.Handler) http.Handler
	// Creators may create groups without belonging to one (M2-D2); everyone
	// else must already be a member of some group. "*" lets anyone (local
	// development only).
	Creators []string
	// Handles names members in getMembers; nil leaves handles out.
	Handles Handles
	// SpaceChanged, if set, is told when a space is created or gains a
	// member, so the indexer picks it up at once (it must not block).
	SpaceChanged func(space string)
}

// CreateInput is a createGroup request.
type CreateInput struct {
	Name, Description, ClientKey string
}

type row struct {
	id, owner, name, status string
	description             *string
	authority, space        *string
	createdAt               time.Time
}

// Create creates a top-level group owned by owner, or finishes the one a
// previous call with the same client key started.
func (s *Service) Create(ctx context.Context, owner syntax.DID, in CreateInput) (*bspoke.GroupDefs_GroupView, error) {
	in.Name, in.Description = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if err := validate(in); err != nil {
		return nil, err
	}
	var desc *string
	if in.Description != "" {
		desc = &in.Description
	}
	if err := s.mayCreate(ctx, owner, in.ClientKey); err != nil {
		return nil, err
	}
	if _, err := s.DB.Exec(ctx, `
		INSERT INTO groups (id, owner_did, client_key, name, description) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (owner_did, client_key) DO NOTHING`,
		syntax.NewTIDNow(0).String(), owner.String(), in.ClientKey, in.Name, desc); err != nil {
		return nil, err
	}
	g, err := s.load(ctx, `WHERE owner_did = $1 AND client_key = $2`, owner.String(), in.ClientKey)
	if err != nil {
		return nil, err
	}
	if g.status != "ready" {
		if err := s.provision(ctx, g); err != nil {
			return nil, fmt.Errorf("creating group %s: %w", g.id, err)
		}
	}
	return view(g), nil
}

// mayCreate applies M2-D2: a caller may create a group if they already
// belong to one or are a listed creator. A retry of a creation that already
// started is always allowed.
func (s *Service) mayCreate(ctx context.Context, caller syntax.DID, clientKey string) error {
	if slices.Contains(s.Creators, caller.String()) || slices.Contains(s.Creators, "*") {
		return nil
	}
	var ok bool
	err := s.DB.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM group_members WHERE did = $1 AND left_at IS NULL)
		    OR EXISTS (SELECT 1 FROM groups WHERE owner_did = $1 AND client_key = $2)`, caller.String(), clientKey).Scan(&ok)
	if err != nil {
		return err
	}
	if !ok {
		return ErrCreationNotAllowed
	}
	return nil
}

// List returns the groups did belongs to, newest first.
func (s *Service) List(ctx context.Context, did syntax.DID) ([]*bspoke.GroupDefs_GroupView, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT g.id, g.owner_did, g.name, g.description, g.authority_did, g.space_uri, g.status, g.created_at
		FROM groups g JOIN group_members m ON m.group_id = g.id AND m.left_at IS NULL
		WHERE m.did = $1 AND g.status = 'ready'
		ORDER BY g.created_at DESC, g.id DESC`, did.String())
	if err != nil {
		return nil, err
	}
	out := []*bspoke.GroupDefs_GroupView{}
	ids := []string{}
	spaces := map[string]string{}
	for rows.Next() {
		var g row
		if err := rows.Scan(&g.id, &g.owner, &g.name, &g.description, &g.authority, &g.space, &g.status, &g.createdAt); err != nil {
			return nil, err
		}
		out = append(out, view(&g))
		ids = append(ids, g.id)
		spaces[g.id] = *g.space
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	topics, err := s.topics(ctx, spaces)
	if err != nil {
		return nil, err
	}
	for i, id := range ids {
		out[i].Topics = topics[id]
	}
	return out, nil
}

// provision runs every creation step. Each one is safe to repeat, so a
// retry after a failure part-way through picks up where it stopped.
func (s *Service) provision(ctx context.Context, g *row) error {
	handle := "g-" + g.id + "." + s.HandleDomain
	password := s.password(g.id)

	var sess *pds.Session
	var err error
	if g.authority == nil {
		sess, err = s.PDS.CreateAccount(ctx, handle, "g-"+g.id+"@"+s.EmailDomain, password)
		if handleTaken(err) {
			// Created by an earlier attempt that failed before recording it.
			sess, err = s.PDS.CreateSession(ctx, handle, password)
		}
		if err != nil {
			return fmt.Errorf("group account: %w", err)
		}
		if _, err := s.DB.Exec(ctx, `UPDATE groups SET authority_did = $2 WHERE id = $1`, g.id, sess.DID); err != nil {
			return err
		}
		g.authority = &sess.DID
	} else if sess, err = s.PDS.CreateSession(ctx, *g.authority, password); err != nil {
		return fmt.Errorf("group account sign-in: %w", err)
	}

	space := fmt.Sprintf("at:space/%s/%s/%s", sess.DID, spaceType, mainSpaceKey)
	if _, err := s.PDS.CreateSpace(ctx, sess, spaceType, mainSpaceKey); err != nil && !pds.IsError(err, "SpaceAlreadyExists") {
		return fmt.Errorf("space: %w", err)
	}
	if _, err := s.DB.Exec(ctx, `UPDATE groups SET space_uri = $2 WHERE id = $1`, g.id, space); err != nil {
		return err
	}
	g.space = &space

	created := g.createdAt.UTC().Format(datetimeLayout)
	profile := bspoke.GroupProfile{LexiconTypeID: profileNSID, Name: g.name, Description: g.description, CreatedAt: created}
	if err := s.PDS.PutRecord(ctx, sess, space, profileNSID, "self", &profile); err != nil {
		return fmt.Errorf("profile: %w", err)
	}
	if err := s.PDS.PutMembers(ctx, sess, space, []pds.Member{{DID: g.owner, Read: true, Write: true}}); err != nil {
		return fmt.Errorf("members: %w", err)
	}
	member := bspoke.GroupMember{LexiconTypeID: memberNSID, Subject: g.owner, JoinedAt: created}
	if err := s.PDS.PutRecord(ctx, sess, space, memberNSID, g.owner, &member); err != nil {
		return fmt.Errorf("member record: %w", err)
	}

	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO group_members (group_id, did, joined_at) VALUES ($1, $2, $3)
			ON CONFLICT (group_id, did) WHERE left_at IS NULL DO NOTHING`, g.id, g.owner, g.createdAt); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE groups SET status = 'ready' WHERE id = $1`, g.id)
		g.status = "ready"
		return err
	})
	if err == nil {
		s.spaceChanged(space)
	}
	return err
}

func (s *Service) spaceChanged(space string) {
	if s.SpaceChanged != nil {
		s.SpaceChanged(space)
	}
}

// Spaces returns every ready group's space: the spaces the indexer syncs.
func (s *Service) Spaces(ctx context.Context) ([]string, error) {
	rows, err := s.DB.Query(ctx, `SELECT space_uri FROM groups WHERE status = 'ready' AND space_uri IS NOT NULL`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// SpaceSession signs in as the account that owns space (its group's
// account). It returns ErrGroupNotFound for a space that isn't a ready group's.
func (s *Service) SpaceSession(ctx context.Context, space string) (*pds.Session, error) {
	g, err := s.load(ctx, `WHERE space_uri = $1 AND status = 'ready'`, space)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrGroupNotFound
	}
	if err != nil {
		return nil, err
	}
	return s.PDS.CreateSession(ctx, *g.authority, s.password(g.id))
}

func handleTaken(err error) bool {
	var e *pds.Error
	return errors.As(err, &e) && (e.Name == "HandleNotAvailable" || strings.Contains(e.Message, "Handle already taken"))
}

func (s *Service) load(ctx context.Context, where string, args ...any) (*row, error) {
	var g row
	err := s.DB.QueryRow(ctx, `
		SELECT id, owner_did, name, description, authority_did, space_uri, status, created_at
		FROM groups `+where, args...).
		Scan(&g.id, &g.owner, &g.name, &g.description, &g.authority, &g.space, &g.status, &g.createdAt)
	return &g, err
}

func (s *Service) password(id string) string {
	m := hmac.New(sha256.New, s.Secret)
	m.Write([]byte("group-account:" + id))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func validate(in CreateInput) error {
	switch {
	case in.Name == "":
		return fmt.Errorf("%w: name is required", ErrInvalid)
	case len(in.Name) > 640 || uniseg.GraphemeClusterCount(in.Name) > 64:
		return fmt.Errorf("%w: name is longer than 64 characters", ErrInvalid)
	case len(in.Description) > 3000 || uniseg.GraphemeClusterCount(in.Description) > 300:
		return fmt.Errorf("%w: description is longer than 300 characters", ErrInvalid)
	case len(in.ClientKey) < 8 || len(in.ClientKey) > 64 || !utf8.ValidString(in.ClientKey):
		return fmt.Errorf("%w: clientKey must be 8 to 64 characters", ErrInvalid)
	}
	return nil
}

func view(g *row) *bspoke.GroupDefs_GroupView {
	v := &bspoke.GroupDefs_GroupView{Name: g.name, Description: g.description, Owner: g.owner, CreatedAt: g.createdAt.UTC().Format(datetimeLayout)}
	if g.space != nil {
		v.Space = *g.space
	}
	return v
}

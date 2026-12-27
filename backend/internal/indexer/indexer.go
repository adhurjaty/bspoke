// Package indexer keeps Postgres in step with the chat messages in every
// group's space (M3 T1).
//
// It runs two connections to the jetstream-spaces sync service, both on its
// private listener: the app control channel, where the backend acts as the
// broker (it lists the spaces it manages and, when asked, hands over a fresh
// delegation from the space's own group account), and one event stream for
// every space of our type. Spike S5 (docs/M3.md) observed what it relies on:
// edits arrive as updates with the whole record, deletes without one, a
// replay re-delivers a deleted message's create before its delete, and a new
// space is picked up within a second of a hint or a minute without one.
package indexer

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/appclient"
	"github.com/bluesky-social/jetstream-spaces/jetstream"
	"github.com/bluesky-social/jetstream-spaces/spaces"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/groups"
	"github.com/adhurjaty/bspoke/backend/internal/pds"
)

const (
	spaceType  = "social.bspoke.group"
	cursorName = "chat"
	// sessionTTL is how long a group account's session is reused for
	// delegations (the PDS rate-limits sign-ins; access tokens last longer).
	sessionTTL = 30 * time.Minute
	// After a failed delegation, requests for that space are refused
	// without asking the PDS, for failBackoffMin doubling up to
	// failBackoffMax. The sync service asks again as soon as it's refused,
	// so without this a PDS rate limit (429) feeds itself: every retry is
	// another request over the limit.
	failBackoffMin = 5 * time.Second
	failBackoffMax = 5 * time.Minute
)

// Spaces lists the spaces we manage and signs in as their owners.
type Spaces interface {
	Spaces(ctx context.Context) ([]string, error)
	// SpaceSession returns groups.ErrGroupNotFound for a space we don't manage.
	SpaceSession(ctx context.Context, space string) (*pds.Session, error)
}

// Delegator issues delegation tokens (our PDS).
type Delegator interface {
	GetDelegationToken(ctx context.Context, s *pds.Session, space string) (string, error)
}

// Config configures an Indexer.
type Config struct {
	DB *pgxpool.Pool
	// SyncURL is the sync service's private root, e.g. http://bspoke-sync:3002.
	SyncURL string
	// BrokerSecret is the sync service's broker token.
	BrokerSecret string
	Spaces       Spaces
	PDS          Delegator
	// OnChange, if set, hears about every message row a batch changed,
	// after the batch commits (live updates). It runs on the stream's
	// goroutine, so it must return quickly.
	OnChange func(ctx context.Context, changes []Change)
	// ArchiveCheckEvery overrides how often a running stream checks the
	// sync archive's ID (default archiveCheckEvery; for tests).
	ArchiveCheckEvery time.Duration

	// Directory and HTTPClient let the reconciler read spaces on their PDS
	// (M5 T1); without a Directory it doesn't run. HTTPClient may be nil.
	Directory  identity.Directory
	HTTPClient *http.Client
	// ReconcileEvery overrides how often the reconciler runs (default
	// reconcileEvery); negative turns it off.
	ReconcileEvery time.Duration
}

// Change is a message row the indexer created, updated or deleted.
type Change struct {
	Op     string // "create", "update" or "delete"
	Space  string
	URI    string
	Author string // the message's author (DID)
	// Backfill marks a message the reconciler recovered long after it was
	// sent: shown, but not pushed.
	Backfill bool
}

// Indexer syncs chat messages into Postgres. Create it with New, then Run.
type Indexer struct {
	cfg Config
	app *appclient.Client

	mu       sync.Mutex
	sessions map[string]cachedSession // by space
	failures map[string]failure       // by space: recent delegation failures
	// spaceCreds caches a space credential per space (blobs.go), shared by
	// image reads and the reconciler.
	spaceCreds map[string]cachedSpace
	spaces     *spaces.Client // reads spaces on their PDS (nil without a Directory)
	// exchange gets a new space credential (exchangeCredential; tests
	// override it).
	exchange func(ctx context.Context, space string) (*spaces.Space, time.Time, error)
	now      func() time.Time // time.Now; tests override it
	notify   chan string

	truth  truthSource // the reconciler's view of the PDS (nil: off)
	rec    reconcileState
	stream streamState
}

// errBackingOff marks a delegation refused without asking the PDS.
var errBackingOff = errors.New("backing off after a failure")

type failure struct {
	err     error
	until   time.Time
	backoff time.Duration
}

type cachedSession struct {
	s  *pds.Session
	at time.Time
}

// New validates cfg and returns an Indexer.
func New(cfg Config) (*Indexer, error) {
	ix := &Indexer{cfg: cfg, sessions: map[string]cachedSession{}, failures: map[string]failure{}, spaceCreds: map[string]cachedSpace{},
		now: time.Now, notify: make(chan string, 64)}
	ix.exchange = ix.exchangeCredential
	app, err := appclient.New(appclient.Config{SyncURL: cfg.SyncURL, BrokerSecret: cfg.BrokerSecret, Backend: broker{ix}})
	if err != nil {
		return nil, err
	}
	ix.app = app
	if cfg.Directory != nil {
		ix.spaces = spaces.NewClient(spaces.ClientOptions{Directory: cfg.Directory, HTTPClient: cfg.HTTPClient})
		ix.truth = pdsTruth{ix: ix}
	}
	return ix, nil
}

// SpaceChanged asks the sync service to look at space again (new, or new
// member) without waiting for its once-a-minute catalogue refresh. It never
// blocks; a hint dropped here is covered by that refresh.
func (ix *Indexer) SpaceChanged(space string) {
	select {
	case ix.notify <- space:
	default:
	}
}

// Run serves the broker and consumes the event stream until ctx ends.
func (ix *Indexer) Run(ctx context.Context) {
	ix.stream.Lock()
	ix.stream.started = time.Now()
	ix.stream.Unlock()
	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		if ix.truth != nil {
			ix.reconcileLoop(ctx)
		}
	}()
	go func() {
		defer wg.Done()
		if err := ix.app.Run(ctx); err != nil && ctx.Err() == nil {
			slog.Error("indexer: broker stopped", "err", err)
		}
	}()
	go func() {
		defer wg.Done()
		ix.sendHints(ctx)
	}()
	backoff := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := ix.consume(ctx)
		ix.streamLive(false)
		if ctx.Err() != nil {
			break
		}
		if time.Since(started) > time.Minute {
			backoff = time.Second
		}
		slog.Warn("indexer: stream ended; reconnecting", "err", err, "in", backoff)
		select {
		case <-ctx.Done():
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, time.Minute)
	}
	wg.Wait()
}

func (ix *Indexer) sendHints(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case space := <-ix.notify:
			ref, err := syntax.ParseSpaceRef(space)
			if err != nil {
				slog.Error("indexer: bad space ref", "space", space, "err", err)
				continue
			}
			// Unavailable while the control channel reconnects; the
			// catalogue refresh picks the space up anyway.
			if err := ix.app.NotifySpaceAvailable(ctx, ref); err != nil {
				slog.Info("indexer: space hint not delivered", "space", space, "err", err)
			}
		}
	}
}

func (ix *Indexer) consume(parent context.Context) error {
	archive, err := ix.archiveID(parent)
	if err != nil {
		return err
	}
	after, err := ix.startCursor(parent, archive)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	every := ix.cfg.ArchiveCheckEvery
	if every <= 0 {
		every = archiveCheckEvery
	}
	go ix.watchArchive(ctx, archive, every, cancel)

	client, err := jetstream.Subscribe(ix.cfg.SyncURL, jetstream.WithSpaces(), jetstream.WithSpaceTypes([]string{spaceType}), jetstream.WithAfterSeq(after))
	if err != nil {
		return fmt.Errorf("subscribe: %w", err)
	}
	defer client.Close()
	slog.Info("indexer: stream started", "archive", archive, "after", after)
	ix.streamStarted(archive, after)
	go ix.watchLive(ctx, func() bool { return client.Stats().LiveConnected })
	for batch, err := range client.Events(ctx) {
		if err != nil {
			if errors.Is(err, jetstream.ErrFatal) {
				return err
			}
			slog.Warn("indexer: stream", "err", err)
			continue
		}
		ix.streamBatch(batch.Events(), batch.LastCursor())
		if err := ix.apply(ctx, batch.Events(), batch.LastCursor()); err != nil {
			if ctx.Err() != nil {
				break // the archive changed mid-batch; the batch rolled back
			}
			return fmt.Errorf("apply: %w", err)
		}
	}
	return context.Cause(ctx)
}

// broker is the appclient.Backend: the sync service asks it which spaces we
// manage and for proof that it may read one.
type broker struct{ ix *Indexer }

func (b broker) ListManagedSpaces(ctx context.Context) ([]syntax.SpaceRef, error) {
	spaces, err := b.ix.cfg.Spaces.Spaces(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]syntax.SpaceRef, 0, len(spaces))
	for _, s := range spaces {
		ref, err := syntax.ParseSpaceRef(s)
		if err != nil {
			slog.Error("indexer: bad space ref in groups", "space", s, "err", err)
			continue
		}
		out = append(out, ref)
	}
	return out, nil
}

// Authorize answers with a delegation from the space's group account, the
// owner (M2 spike S4 showed the owner's delegation authorizes sync).
func (b broker) Authorize(ctx context.Context, req appclient.AuthorizationRequest, respond func(appclient.Authorization) error) error {
	space := req.Space.String()
	grantID := "group-account:" + req.Space.SpaceAuthority().String()
	for _, ex := range req.ExcludeGrantIDs {
		if ex == grantID {
			return appclient.ErrNoEligibleGrant // our only grant was refused
		}
	}
	token, err := b.ix.delegation(ctx, space)
	if errors.Is(err, groups.ErrGroupNotFound) {
		return appclient.ErrSpaceNotManaged
	}
	if err != nil {
		if !errors.Is(err, errBackingOff) { // logged once when it started
			slog.Error("indexer: delegation", "space", space, "err", err)
		}
		return appclient.ErrUnavailable
	}
	slog.Debug("indexer: authorized", "space", space)
	return respond(appclient.Authorization{DelegationToken: token, GrantID: grantID})
}

// delegation gets a delegation token for space, reusing the group account's
// session and signing in again once if the PDS turns it down. After a
// failure it backs off (failBackoffMin): until then it returns the same
// error without asking the PDS.
func (ix *Indexer) delegation(ctx context.Context, space string) (string, error) {
	ix.mu.Lock()
	f, failed := ix.failures[space]
	ix.mu.Unlock()
	if failed && ix.now().Before(f.until) {
		return "", fmt.Errorf("%w: %w", errBackingOff, f.err)
	}
	token, err := ix.delegate(ctx, space)
	ix.mu.Lock()
	defer ix.mu.Unlock()
	switch {
	case err == nil || errors.Is(err, groups.ErrGroupNotFound) || ctx.Err() != nil:
		delete(ix.failures, space)
	default:
		backoff := failBackoffMin
		if failed {
			backoff = min(f.backoff*2, failBackoffMax)
		}
		ix.failures[space] = failure{err: err, until: ix.now().Add(backoff), backoff: backoff}
		if !failed {
			slog.Warn("indexer: delegation failing; backing off", "space", space, "for", backoff, "err", err)
		}
		return "", err
	}
	return token, err
}

func (ix *Indexer) delegate(ctx context.Context, space string) (string, error) {
	for attempt := 0; ; attempt++ {
		s, err := ix.session(ctx, space, attempt > 0)
		if err != nil {
			return "", err
		}
		token, err := ix.cfg.PDS.GetDelegationToken(ctx, s, space)
		var e *pds.Error
		// A cached session can be stale, or outlive its group: deleted with
		// the last member's account (M5 T9). Looking again finds that out,
		// and the sync service is then told the space isn't ours.
		if attempt == 0 && errors.As(err, &e) && (e.Status == 401 || strings.Contains(e.Name, "Token") ||
			e.Name == "AccountNotFound" || e.Name == "SpaceNotFound") {
			continue
		}
		return token, err
	}
}

func (ix *Indexer) session(ctx context.Context, space string, fresh bool) (*pds.Session, error) {
	ix.mu.Lock()
	c, ok := ix.sessions[space]
	ix.mu.Unlock()
	if ok && !fresh && time.Since(c.at) < sessionTTL {
		return c.s, nil
	}
	s, err := ix.cfg.Spaces.SpaceSession(ctx, space)
	if err != nil {
		return nil, err
	}
	ix.mu.Lock()
	ix.sessions[space] = cachedSession{s, time.Now()}
	ix.mu.Unlock()
	return s, nil
}

// Command api is the bspoke backend (api.bspoke.social).
//
// Environment:
//
//	DATABASE_URL  Postgres URL (required); migrations run at startup
//	PUBLIC_HOST   host of our did:web and service endpoint (default api.bspoke.social)
//	PLC_URL       PLC directory for resolving callers' DIDs (default https://plc.directory)
//	PORT          listen port (default 8080)
//	PDS_URL               our PDS, where group accounts live (default https://pds.bspoke.social)
//	PDS_PUBLIC_URL        our PDS as DID documents name it (default PDS_URL); when the
//	                      two differ (the local stack), requests to it go to PDS_URL
//	PDS_ADMIN_PASSWORD    the PDS admin password (required; creates group accounts)
//	GROUP_ACCOUNT_SECRET  derives group account passwords (required; never rotate
//	                      without migrating existing group accounts)
//	GROUP_HANDLE_DOMAIN   group accounts are g-<id>.<domain> (default bspoke.social)
//	GROUP_EMAIL_DOMAIN    placeholder email domain for them (default users.bspoke.social)
//	BRIDGE_SECRET         derives Google/Apple users' account passwords (required; never
//	                      rotate without migrating existing accounts)
//	GOOGLE_CLIENT_IDS     comma-separated client IDs accepted as the ID-token audience
//	                      (default: the bspoke web client)
//	APPLE_BUNDLE_IDS      comma-separated bundle IDs accepted as the Apple identity-token
//	                      audience (default social.bspoke)
//	APPLE_TEAM_ID         Apple developer team, for revoking a deleted account's Apple
//	                      sign-in; with APPLE_SIGNIN_KEY_ID and APPLE_SIGNIN_KEY (the
//	                      Sign in with Apple key's .p8 contents). Unset: not revoked
//	USER_HANDLE_DOMAIN    Google and Apple users get <name>.<domain> (default bspoke.social)
//	INVITE_BASE_URL       invite links are <url><code> (default https://bspoke.social/i/)
//	WEB_ORIGINS           comma-separated origins allowed to fetch invite previews
//	                      (default https://bspoke.social)
//	GROUP_CREATOR_DIDS    comma-separated DIDs that may create groups without
//	                      belonging to one (everyone else must; see docs/M2.md D2)
//	SYNC_URL              the sync service's private root (e.g. http://bspoke-sync:3002);
//	                      unset turns the message indexer off
//	BROKER_SECRET         the sync service's broker token (required with SYNC_URL)
//	RECONCILE_EVERY       how often the reconciler compares spaces with the PDS
//	                      (Go duration, default 5m; "off" turns it off)
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/bluesky-social/indigo/atproto/auth"
	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/indigo/util/ssrf"
	"github.com/ipfs/go-cid"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/time/rate"

	"github.com/adhurjaty/bspoke/backend/internal/account"
	"github.com/adhurjaty/bspoke/backend/internal/chat"
	"github.com/adhurjaty/bspoke/backend/internal/db"
	"github.com/adhurjaty/bspoke/backend/internal/didweb"
	"github.com/adhurjaty/bspoke/backend/internal/groups"
	"github.com/adhurjaty/bspoke/backend/internal/images"
	"github.com/adhurjaty/bspoke/backend/internal/indexer"
	"github.com/adhurjaty/bspoke/backend/internal/live"
	"github.com/adhurjaty/bspoke/backend/internal/moderation"
	"github.com/adhurjaty/bspoke/backend/internal/pds"
	"github.com/adhurjaty/bspoke/backend/internal/profiles"
	"github.com/adhurjaty/bspoke/backend/internal/push"
	"github.com/adhurjaty/bspoke/backend/internal/ratelimit"
	"github.com/adhurjaty/bspoke/backend/internal/server"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/backend/internal/signin"
	"github.com/adhurjaty/bspoke/backend/internal/viewerchoices"
	"github.com/adhurjaty/bspoke/backend/internal/viewers"
)

// googleWebClientID is the bspoke "web application" OAuth client in Google
// Cloud. The app requests ID tokens for it on Android and iOS.
const googleWebClientID = "708171874870-47gghlibltrbrtgasm52cge8mgqkmv66.apps.googleusercontent.com"

// version is the git commit, set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run(ctx context.Context) error {
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		return errors.New("DATABASE_URL is required")
	}
	host := envOr("PUBLIC_HOST", "api.bspoke.social")
	pool, err := db.Open(ctx, dbURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	adminPassword, groupSecret, bridgeSecret := os.Getenv("PDS_ADMIN_PASSWORD"), os.Getenv("GROUP_ACCOUNT_SECRET"), os.Getenv("BRIDGE_SECRET")
	if adminPassword == "" || len(groupSecret) < 32 || len(bridgeSecret) < 32 {
		return errors.New("PDS_ADMIN_PASSWORD, GROUP_ACCOUNT_SECRET and BRIDGE_SECRET (32+ characters each) are required")
	}
	pdsClient := &pds.Client{URL: envOr("PDS_URL", "https://pds.bspoke.social"), AdminPassword: adminPassword}
	emailDomain := envOr("GROUP_EMAIL_DOMAIN", "users.bspoke.social")
	signinSvc := &signin.Service{
		DB:            pool,
		PDS:           pdsClient,
		Verifier:      signin.NewGoogleVerifier(ctx, strings.Split(envOr("GOOGLE_CLIENT_IDS", googleWebClientID), ",")),
		AppleVerifier: signin.NewAppleVerifier(ctx, strings.Split(envOr("APPLE_BUNDLE_IDS", "social.bspoke"), ",")),
		Secret:        []byte(bridgeSecret),
		HandleDomain:  envOr("USER_HANDLE_DOMAIN", "bspoke.social"),
		EmailDomain:   emailDomain,
	}
	// Moderators (the developer) act on reports in any group and get a push
	// for each new one (App Store guideline 1.2).
	moderators := splitList(os.Getenv("MODERATOR_DIDS"))
	groupSvc := &groups.Service{
		DB:            pool,
		PDS:           pdsClient,
		Secret:        []byte(groupSecret),
		HandleDomain:  envOr("GROUP_HANDLE_DOMAIN", "bspoke.social"),
		EmailDomain:   emailDomain,
		InviteBaseURL: envOr("INVITE_BASE_URL", "https://bspoke.social/i/"),
		WebOrigins:    strings.Split(envOr("WEB_ORIGINS", "https://bspoke.social"), ","),
		// One page view is one call; this allows a burst of 10, then one every 2s.
		PreviewLimit: ratelimit.PerIP(rate.Every(2*time.Second), 10),
		Creators:     splitList(os.Getenv("GROUP_CREATOR_DIDS")),
		Moderators:   moderators,
	}
	signinSvc.Invites = groupSvc

	dir := serviceauth.NewDirectory(envOr("PLC_URL", identity.DefaultPLCURL), "bspoke-api/"+version)
	groupSvc.Handles = directoryHandles{dir}
	profileSvc := &profiles.Service{DB: pool}
	groupSvc.Profiles = profileSvc
	validator := &auth.ServiceAuthValidator{Audience: didweb.Audience(host), Dir: dir}
	// Bad service-auth tokens: 20 per IP, then one every 6 s (M5 T5). Valid
	// callers are never limited.
	authLimit := ratelimit.NewFailures(rate.Every(6*time.Second), 20)
	api := server.New(host, version, pool, validator, serviceauth.RejectBlueskyHosted(dir), serviceauth.WithFailureLimit(authLimit))
	groupSvc.Register(api.HandleXRPC, api.HandlePublicXRPC)
	profileSvc.Register(api.HandleXRPC)
	(&viewerchoices.Service{DB: pool}).Register(api.HandleXRPC)
	chatSvc := &chat.Service{DB: pool, Handles: groupSvc.Handles, Profiles: profileSvc}
	chatSvc.Register(api.HandleXRPC)
	hub := &live.Hub{DB: pool, Views: chatSvc, Validator: validator, Policy: serviceauth.RejectBlueskyHosted(dir), AuthLimit: authLimit}
	api.Handle("GET /ws", hub)
	modSvc := &moderation.Service{DB: pool, Views: chatSvc, Handles: groupSvc.Handles, Profiles: profileSvc, Hidden: hub.Hide, Moderators: moderators}
	modSvc.Register(api.HandleXRPC)
	accountSvc := &account.Service{DB: pool, Groups: groupSvc, PDS: pdsClient, Hidden: hub.Hide, Refreshed: hub.Refresh, Apple: appleRevoker(signinSvc.AppleVerifier)}
	accountSvc.Register(api.HandleXRPC)
	pushSvc := &push.Service{DB: pool, Handles: groupSvc.Handles, Profiles: profileSvc, Active: hub.Active}
	pushSvc.RegisterMethods(api.HandleXRPC)
	pushSvc.Start(ctx)
	modSvc.Reported = func(_ context.Context, n moderation.Notice) {
		reason := map[string]string{"spam": "Spam", "harassment": "Harassment"}[n.Reason]
		if reason == "" {
			reason = "Something else"
		}
		text := n.Text
		if strings.TrimSpace(text) == "" {
			text = push.ImagesLabel(n.Images)
		}
		pushSvc.Alert(moderators, "New report in "+n.Group, reason+": "+text, map[string]string{"kind": "report", "space": n.Space})
	}
	// Viewers (M12): read from each author's PDS, kept by version.
	viewerSvc := &viewers.Service{
		DB:      pool,
		Source:  &viewers.PDSSource{Dir: dir, HTTP: viewerHTTPClient()},
		Handles: groupSvc.Handles,
		Names:   profileSvc,
		Reported: func(_ context.Context, r viewers.Report) {
			reason := map[string]string{"spam": "Spam", "harassment": "Harassment", "privacy": "Privacy"}[r.Reason]
			if reason == "" {
				reason = "Something else"
			}
			pushSvc.Alert(moderators, "Viewer reported: "+r.Name, reason+", by "+r.Author, map[string]string{"kind": "viewerReport"})
		},
	}
	viewerSvc.Register(api.HandleXRPC, ratelimit.PerIP(rate.Every(time.Second), 30))
	ix := startIndexer(ctx, pool, groupSvc, pdsClient, dir, func(ctx context.Context, changes []indexer.Change) {
		hub.Publish(ctx, changes)
		pushSvc.Notify(ctx, changes)
	})
	// Images in messages (M8 T3) are read with the indexer's space credentials.
	imageSvc := &images.Service{DB: pool, Moderators: moderators}
	if ix != nil {
		imageSvc.Blobs = ix
		groupSvc.Blobs = iconBlobs{ix}
	}
	imageSvc.Register(api.HandleXRPC)
	// /health (M5 T3): the outside check alerts when it fails.
	if os.Getenv("SYNC_URL") != "" {
		api.AddCheck("indexer", func(context.Context) (any, string) {
			if ix == nil {
				return nil, "indexer not started"
			}
			return ix.Health()
		})
	}
	api.AddCheck("push", func(context.Context) (any, string) { return pushSvc.Stats(), "" })
	signinSvc.Register(api.HandlePublicXRPC)
	srv := &http.Server{
		Addr:              ":" + envOr("PORT", "8080"),
		Handler:           api,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	slog.Info("listening", "addr", srv.Addr, "did", didweb.DID(host), "version", version)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// startIndexer runs the message indexer if SYNC_URL is set, handing its
// changes to onChange (live clients and pushes).
// startIndexer starts the indexer, or returns nil if it isn't configured or
// can't start.
func startIndexer(ctx context.Context, pool *pgxpool.Pool, groupSvc *groups.Service, pdsClient *pds.Client, dir identity.Directory, onChange func(context.Context, []indexer.Change)) *indexer.Indexer {
	syncURL := os.Getenv("SYNC_URL")
	if syncURL == "" {
		slog.Warn("SYNC_URL not set: messages aren't indexed")
		return nil
	}
	ix, err := indexer.New(indexer.Config{
		DB: pool, SyncURL: syncURL, BrokerSecret: os.Getenv("BROKER_SECRET"),
		Spaces: groupSvc, PDS: pdsClient, OnChange: onChange,
		Directory: dir, HTTPClient: pdsHTTPClient(), ReconcileEvery: reconcileEvery(),
	})
	if err != nil {
		slog.Error("indexer not started", "err", err)
		return nil
	}
	groupSvc.SpaceChanged = ix.SpaceChanged
	go ix.Run(ctx)
	return ix
}

// appleRevoker revokes Apple sign-ins of deleted accounts (M5-D4), or is
// nil (logged) when the Sign in with Apple key isn't configured.
func appleRevoker(v signin.Verifier) account.AppleRevoker {
	team, keyID, key := os.Getenv("APPLE_TEAM_ID"), os.Getenv("APPLE_SIGNIN_KEY_ID"), os.Getenv("APPLE_SIGNIN_KEY")
	if team == "" || keyID == "" || key == "" {
		slog.Warn("APPLE_TEAM_ID, APPLE_SIGNIN_KEY_ID or APPLE_SIGNIN_KEY not set: deleted accounts' Apple sign-ins aren't revoked")
		return nil
	}
	clientID := strings.Split(envOr("APPLE_BUNDLE_IDS", "social.bspoke"), ",")[0]
	r, err := signin.NewAppleRevoker(team, keyID, clientID, []byte(key), v)
	if err != nil {
		slog.Error("APPLE_SIGNIN_KEY unusable: deleted accounts' Apple sign-ins aren't revoked", "err", err)
		return nil
	}
	return r
}

func reconcileEvery() time.Duration {
	v := os.Getenv("RECONCILE_EVERY")
	if v == "off" {
		return -1
	}
	d, err := time.ParseDuration(v)
	if v != "" && (err != nil || d <= 0) {
		slog.Error("RECONCILE_EVERY isn't a positive duration; using the default", "value", v)
		return 0
	}
	return d
}

// viewerHTTPClient reads viewers from authors' PDSes. Anyone can publish
// one, so it reaches public addresses only, except on the local stack,
// where the PDS is on localhost (PDS_PUBLIC_URL, as pdsHTTPClient).
func viewerHTTPClient() *http.Client {
	if os.Getenv("PDS_PUBLIC_URL") != "" {
		return pdsHTTPClient()
	}
	return &http.Client{Timeout: 15 * time.Second, Transport: ssrf.PublicOnlyTransport()}
}

// pdsHTTPClient is the reconciler's client for reading spaces. On the local
// stack DID documents name the PDS as http://localhost:2583, which the
// backend's container reaches as PDS_URL; PDS_PUBLIC_URL says so.
func pdsHTTPClient() *http.Client {
	public, internal := os.Getenv("PDS_PUBLIC_URL"), envOr("PDS_URL", "https://pds.bspoke.social")
	if public == "" || public == internal {
		return &http.Client{Timeout: time.Minute}
	}
	from, err1 := url.Parse(public)
	to, err2 := url.Parse(internal)
	if err1 != nil || err2 != nil {
		slog.Error("PDS_PUBLIC_URL or PDS_URL doesn't parse; not rewriting", "public", public, "internal", internal)
		return &http.Client{Timeout: time.Minute}
	}
	return &http.Client{Timeout: time.Minute, Transport: rewriteHost{from: from, to: to}}
}

type rewriteHost struct{ from, to *url.URL }

func (r rewriteHost) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme == r.from.Scheme && req.URL.Host == r.from.Host {
		req = req.Clone(req.Context())
		req.URL.Scheme, req.URL.Host, req.Host = r.to.Scheme, r.to.Host, r.to.Host
	}
	return http.DefaultTransport.RoundTrip(req)
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// splitList splits a comma-separated setting, dropping empty entries.
func splitList(v string) []string {
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// iconBlobs reads group icons through the indexer, reporting a missing blob
// as groups.ErrIconNotFound.
type iconBlobs struct{ ix *indexer.Indexer }

func (b iconBlobs) Blob(ctx context.Context, space string, author syntax.DID, c cid.Cid) (io.ReadCloser, error) {
	rc, err := b.ix.Blob(ctx, space, author, c)
	if errors.Is(err, indexer.ErrBlobNotFound) {
		return nil, fmt.Errorf("%w: %w", groups.ErrIconNotFound, err)
	}
	return rc, err
}

// directoryHandles names group members from the identity directory.
type directoryHandles struct{ dir identity.Directory }

func (d directoryHandles) Handle(ctx context.Context, did syntax.DID) string {
	ident, err := d.dir.LookupDID(ctx, did)
	if err != nil || ident.Handle == syntax.HandleInvalid {
		return ""
	}
	return ident.Handle.String()
}

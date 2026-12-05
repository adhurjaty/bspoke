// Command api is the bspoke backend (api.bspoke.social).
//
// Environment:
//
//	DATABASE_URL  Postgres URL (required); migrations run at startup
//	PUBLIC_HOST   host of our did:web and service endpoint (default api.bspoke.social)
//	PLC_URL       PLC directory for resolving callers' DIDs (default https://plc.directory)
//	PORT          listen port (default 8080)
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/bluesky-social/indigo/atproto/auth"
	"github.com/bluesky-social/indigo/atproto/identity"

	"github.com/adhurjaty/friend-organizer/backend/internal/db"
	"github.com/adhurjaty/friend-organizer/backend/internal/didweb"
	"github.com/adhurjaty/friend-organizer/backend/internal/server"
	"github.com/adhurjaty/friend-organizer/backend/internal/serviceauth"
)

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

	validator := &auth.ServiceAuthValidator{
		Audience: didweb.Audience(host),
		Dir:      serviceauth.NewDirectory(envOr("PLC_URL", identity.DefaultPLCURL), "bspoke-api/"+version),
	}
	srv := &http.Server{
		Addr:              ":" + envOr("PORT", "8080"),
		Handler:           server.New(host, version, pool, validator),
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

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

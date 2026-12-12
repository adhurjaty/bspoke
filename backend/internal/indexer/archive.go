package indexer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// The sync service's cursor is a position in one archive. If the service
// loses its data, it starts a new archive with a new ID and numbers from 1
// again, and a saved cursor would skip the new archive's events up to it
// (M5 spike S1). So the cursor is saved with its archive's ID, and the
// index is rebuilt from the start when the ID changes.

const (
	statusPath = "/xrpc/network.bsky.jetstream.spaces.getStatus"
	// archiveCheckEvery is how often a running stream checks that the
	// archive is still the one it started on: a stream reconnects to a new
	// archive by itself, carrying on from the old position.
	archiveCheckEvery = 30 * time.Second
)

var errArchiveChanged = errors.New("indexer: sync archive changed")

// archiveID asks the sync service which archive it serves.
func (ix *Indexer) archiveID(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(ix.cfg.SyncURL, "/")+statusPath, nil)
	if err != nil {
		return "", err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("sync status: HTTP %d", resp.StatusCode)
	}
	var status struct {
		ArchiveID string `json:"archiveId"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
		return "", fmt.Errorf("sync status: %w", err)
	}
	if status.ArchiveID == "" {
		return "", errors.New("sync status: no archiveId")
	}
	return status.ArchiveID, nil
}

// startCursor returns where to resume in archive id. A cursor from another
// archive means a rebuild: the cursor and every message's seq go back to 0,
// so the new archive's events replay over the rows (each row's seq guards
// against older events, and the old archive's numbers would block the new
// one's). The replay reports only real changes (see applyEvent), so it
// doesn't push or broadcast old messages again.
func (ix *Indexer) startCursor(ctx context.Context, id string) (uint64, error) {
	var seq uint64
	err := pgx.BeginFunc(ctx, ix.cfg.DB, func(tx pgx.Tx) error {
		var saved int64
		var savedID *string
		err := tx.QueryRow(ctx, `SELECT seq, archive_id FROM sync_cursors WHERE name = $1 FOR UPDATE`, cursorName).Scan(&saved, &savedID)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			seq = 0
			_, err = tx.Exec(ctx, `INSERT INTO sync_cursors (name, seq, archive_id) VALUES ($1, 0, $2)`, cursorName, id)
			return err
		case err != nil:
			return err
		case savedID == nil:
			// Saved before archive IDs were kept: it belongs to the archive
			// the service has now (the service never lost its data before).
			slog.Info("indexer: cursor adopted by the current sync archive", "archive", id, "seq", saved)
			seq = uint64(saved)
			_, err = tx.Exec(ctx, `UPDATE sync_cursors SET archive_id = $2, updated_at = now() WHERE name = $1`, cursorName, id)
			return err
		case *savedID == id:
			seq = uint64(saved)
			return nil
		}
		tag, err := tx.Exec(ctx, `UPDATE messages SET seq = 0`)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE reactions SET seq = 0`); err != nil {
			return err
		}
		slog.Warn("indexer: sync archive changed; rebuilding from the start",
			"was", *savedID, "now", id, "old_seq", saved, "messages", tag.RowsAffected())
		seq = 0
		_, err = tx.Exec(ctx, `UPDATE sync_cursors SET seq = 0, archive_id = $2, updated_at = now() WHERE name = $1`, cursorName, id)
		return err
	})
	return seq, err
}

// watchArchive ends the stream (through cancel) when the sync service starts
// serving a different archive. Failed checks are ignored: the service may be
// restarting, and the stream reports its own errors.
func (ix *Indexer) watchArchive(ctx context.Context, id string, every time.Duration, cancel context.CancelCauseFunc) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			now, err := ix.archiveID(ctx)
			if err == nil && now != id {
				slog.Warn("indexer: sync archive changed under the stream", "was", id, "now", now)
				cancel(errArchiveChanged)
				return
			}
		}
	}
}

package indexer

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/bluesky-social/jetstream-spaces/jetstream"
)

// What /health reports about the indexer (M5 T3, D1): whether the stream is
// up, how late its last events were, and the reconciler's last run.

const (
	// streamDownFor: a stream down this long fails /health (a sync service
	// restart takes well under a minute).
	streamDownFor = 5 * time.Minute
	// reconcileLate: no reconciler run in this many intervals fails /health.
	reconcileLate = 4
	// liveCheckEvery: how often the stream client is asked whether its live
	// connection is open (it reconnects by itself, reporting only errors).
	liveCheckEvery = 10 * time.Second
)

// StreamStats describes the sync stream.
type StreamStats struct {
	Connected bool      `json:"connected"`
	Since     time.Time `json:"since"` // when it connected, or stopped
	Archive   string    `json:"archive,omitempty"`
	Cursor    uint64    `json:"cursor"`
	// LastEventAt is when the last batch arrived; LastLagMs how long after
	// its newest write that was (the stream's delay, D3).
	LastEventAt time.Time `json:"lastEventAt,omitzero"`
	LastLagMs   int64     `json:"lastLagMs"`
}

// Health is the indexer's part of /health.
type Health struct {
	Stream     StreamStats    `json:"stream"`
	Reconciler ReconcileStats `json:"reconciler"`
}

type streamState struct {
	sync.Mutex
	stats   StreamStats
	started time.Time // when the indexer started
}

// streamStarted records a new subscription; it counts as connected once
// its live connection is open (watchLive).
func (ix *Indexer) streamStarted(archive string, after uint64) {
	ix.stream.Lock()
	defer ix.stream.Unlock()
	ix.stream.stats.Archive = archive
	ix.stream.stats.Cursor = after
	if ix.stream.stats.Since.IsZero() {
		ix.stream.stats.Since = time.Now()
	}
}

// streamLive records whether the live connection is open.
func (ix *Indexer) streamLive(up bool) {
	ix.stream.Lock()
	defer ix.stream.Unlock()
	if ix.stream.stats.Connected != up || ix.stream.stats.Since.IsZero() {
		ix.stream.stats.Connected = up
		ix.stream.stats.Since = time.Now()
	}
}

// watchLive samples the client's live connection until ctx ends.
func (ix *Indexer) watchLive(ctx context.Context, live func() bool) {
	t := time.NewTicker(liveCheckEvery)
	defer t.Stop()
	for {
		ix.streamLive(live())
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (ix *Indexer) streamBatch(events []jetstream.Event, cursor uint64) {
	now := time.Now()
	var newest int64
	for i := range events {
		newest = max(newest, events[i].TimeUS)
	}
	ix.stream.Lock()
	defer ix.stream.Unlock()
	ix.stream.stats.Cursor = max(ix.stream.stats.Cursor, cursor)
	ix.stream.stats.LastEventAt = now
	if newest > 0 {
		ix.stream.stats.LastLagMs = max(0, now.Sub(time.UnixMicro(newest)).Milliseconds())
	}
}

// Health reports the stream and the reconciler, and a problem (empty if
// none) that should fail /health: the stream down for 5 minutes, or the
// reconciler not running.
func (ix *Indexer) Health() (Health, string) {
	ix.stream.Lock()
	h := Health{Stream: ix.stream.stats}
	started := ix.stream.started
	ix.stream.Unlock()
	h.Reconciler = ix.ReconcileStats()

	now := time.Now()
	if !h.Stream.Connected && !h.Stream.Since.IsZero() && now.Sub(h.Stream.Since) > streamDownFor {
		return h, fmt.Sprintf("indexer stream down since %s", h.Stream.Since.UTC().Format(time.RFC3339))
	}
	if every := ix.reconcileInterval(); ix.truth != nil && every > 0 && !started.IsZero() {
		late := time.Duration(reconcileLate) * every
		last := h.Reconciler.LastRun
		if last.IsZero() {
			last = started
		}
		if now.Sub(last) > late+every { // the first run waits one interval
			return h, fmt.Sprintf("reconciler hasn't run since %s", last.UTC().Format(time.RFC3339))
		}
	}
	return h, ""
}

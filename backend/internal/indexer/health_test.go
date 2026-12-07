package indexer

import (
	"strings"
	"testing"
	"time"

	"github.com/bluesky-social/jetstream-spaces/jetstream"
)

func TestHealth(t *testing.T) {
	ix := &Indexer{cfg: Config{ReconcileEvery: time.Minute}, truth: &fakeTruth{}}
	ix.stream.started = time.Now()
	if _, p := ix.Health(); p != "" {
		t.Fatalf("just started: %q", p)
	}

	ix.streamStarted("A", 10)
	ix.streamLive(true)
	ix.streamBatch([]jetstream.Event{{TimeUS: time.Now().Add(-1500 * time.Millisecond).UnixMicro()}}, 12)
	h, p := ix.Health()
	if p != "" || !h.Stream.Connected || h.Stream.Cursor != 12 || h.Stream.LastLagMs < 1400 || h.Stream.LastLagMs > 5000 {
		t.Fatalf("streaming: %+v %q", h.Stream, p)
	}

	// Down briefly is fine; down 5 minutes fails.
	ix.streamLive(false)
	if _, p := ix.Health(); p != "" {
		t.Fatalf("just dropped: %q", p)
	}
	ix.stream.stats.Since = time.Now().Add(-6 * time.Minute)
	if _, p := ix.Health(); !strings.Contains(p, "stream down") {
		t.Fatalf("down 6 minutes: %q", p)
	}
	ix.streamLive(true)

	// The reconciler: none for 5 intervals (its first waits one) fails.
	ix.stream.started = time.Now().Add(-6 * time.Minute)
	if _, p := ix.Health(); !strings.Contains(p, "reconciler") {
		t.Fatalf("no reconciler run: %q", p)
	}
	ix.rec.stats.LastRun = time.Now().Add(-time.Minute)
	if _, p := ix.Health(); p != "" {
		t.Fatalf("recent run: %q", p)
	}
	ix.cfg.ReconcileEvery = -1 // off
	ix.rec.stats.LastRun = time.Time{}
	if _, p := ix.Health(); p != "" {
		t.Fatalf("reconciler off: %q", p)
	}
}

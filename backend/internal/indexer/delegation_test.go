package indexer

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/adhurjaty/bspoke/backend/internal/groups"
	"github.com/adhurjaty/bspoke/backend/internal/pds"
)

type fakeSpaces struct{ signIns int }

func (f *fakeSpaces) Spaces(context.Context) ([]string, error) { return nil, nil }
func (f *fakeSpaces) SpaceSession(_ context.Context, space string) (*pds.Session, error) {
	if space == "gone" {
		return nil, groups.ErrGroupNotFound
	}
	f.signIns++
	return &pds.Session{}, nil
}

type fakeDelegator struct {
	calls int
	err   error
}

func (f *fakeDelegator) GetDelegationToken(context.Context, *pds.Session, string) (string, error) {
	f.calls++
	if f.err != nil {
		return "", f.err
	}
	return "token", nil
}

// A failing PDS (a 429, say) is asked again only after a growing backoff,
// not on every request: the sync service retries at once when refused, and
// each retry would be one more request over the rate limit.
func TestDelegationBacksOff(t *testing.T) {
	ctx := context.Background()
	clock := time.Date(2026, 12, 13, 21, 0, 0, 0, time.UTC)
	pdsFake := &fakeDelegator{err: &pds.Error{Status: 429, Name: "RateLimitExceeded"}}
	ix := &Indexer{
		cfg:      Config{Spaces: &fakeSpaces{}, PDS: pdsFake},
		sessions: map[string]cachedSession{},
		failures: map[string]failure{},
		now:      func() time.Time { return clock },
	}

	if _, err := ix.delegation(ctx, "s"); err == nil {
		t.Fatal("want the PDS's error")
	}
	for range 100 { // the sync service retrying at once
		if _, err := ix.delegation(ctx, "s"); !errors.Is(err, errBackingOff) {
			t.Fatalf("while backing off: err = %v, want errBackingOff", err)
		}
	}
	if pdsFake.calls != 1 {
		t.Fatalf("PDS asked %d times while backing off, want 1", pdsFake.calls)
	}

	// After the backoff it asks again; a second failure doubles it.
	clock = clock.Add(failBackoffMin)
	ix.delegation(ctx, "s")
	if pdsFake.calls != 2 {
		t.Fatalf("after the backoff: PDS asked %d times, want 2", pdsFake.calls)
	}
	clock = clock.Add(failBackoffMin)
	if _, err := ix.delegation(ctx, "s"); !errors.Is(err, errBackingOff) {
		t.Fatalf("backoff didn't double: err = %v", err)
	}
	clock = clock.Add(failBackoffMin)

	// Once the PDS answers, the backoff is forgotten.
	pdsFake.err = nil
	if tok, err := ix.delegation(ctx, "s"); err != nil || tok != "token" {
		t.Fatalf("after recovery: %q, %v", tok, err)
	}
	pdsFake.err = errors.New("down")
	ix.delegation(ctx, "s")
	clock = clock.Add(failBackoffMin)
	pdsFake.err = nil
	if _, err := ix.delegation(ctx, "s"); err != nil {
		t.Fatalf("backoff after a success should start again at the minimum: %v", err)
	}

	// Other spaces are unaffected, and a space that isn't ours isn't a failure.
	pdsFake.err = errors.New("down")
	ix.delegation(ctx, "s")
	pdsFake.err = nil
	if _, err := ix.delegation(ctx, "other"); err != nil {
		t.Fatalf("another space: %v", err)
	}
	for range 2 {
		if _, err := ix.delegation(ctx, "gone"); !errors.Is(err, groups.ErrGroupNotFound) {
			t.Fatalf("not ours: err = %v", err)
		}
	}
}

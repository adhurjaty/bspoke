package moderation

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"

	"github.com/adhurjaty/bspoke/backend/internal/chat"
	"github.com/adhurjaty/bspoke/backend/internal/db/dbtest"
)

const (
	space = "at:space/did:plc:group0000000000000000000/social.bspoke.group/main"
	owner = syntax.DID("did:plc:owner0000000000000000000")
	dave  = syntax.DID("did:plc:dave00000000000000000000")
	erin  = syntax.DID("did:plc:erin00000000000000000000")
	carol = syntax.DID("did:plc:carol0000000000000000000") // not a member
)

var (
	ownerMsg = space + "/" + owner.String() + "/social.bspoke.chat.message/m1"
	daveMsg  = space + "/" + dave.String() + "/social.bspoke.chat.message/m2"
	erinMsg  = space + "/" + erin.String() + "/social.bspoke.chat.message/m3"
)

// fixture: owner's group with dave and erin; one message from each.
func fixture(t *testing.T) (*Service, *chat.Service, *[]string) {
	t.Helper()
	pool := dbtest.Open(t)
	ctx := context.Background()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO groups (id, owner_did, client_key, name, authority_did, space_uri, status)
	      VALUES ('g1', $1, 'key-00001', 'G', 'did:plc:group0000000000000000000', $2, 'ready')`, owner, space)
	for _, d := range []syntax.DID{owner, dave, erin} {
		exec(`INSERT INTO group_members (group_id, did, joined_at) VALUES ('g1', $1, '2026-12-01')`, d)
	}
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	for i, uri := range []string{ownerMsg, daveMsg, erinMsg} {
		author := []syntax.DID{owner, dave, erin}[i]
		exec(`INSERT INTO messages (uri, space, author_did, rkey, topic, text, created_at, sent_at, seq)
		      VALUES ($1, $2, $3, $4, 'general', 'text', $5, $5, $6)`, uri, space, author, uri[len(uri)-2:], base.Add(time.Duration(i)*time.Minute), i+1)
	}
	views := &chat.Service{DB: pool}
	var hidden []string
	s := &Service{DB: pool, Views: views, Hidden: func(_ context.Context, sp, uri string) { hidden = append(hidden, uri) }}
	return s, views, &hidden
}

// visible lists the URIs viewer sees in history and on Home.
func visible(t *testing.T, c *chat.Service, viewer syntax.DID) (history, home []string) {
	t.Helper()
	ctx := context.Background()
	msgs, _, err := c.Messages(ctx, viewer, chat.Query{Space: space})
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range msgs {
		history = append(history, m.Uri)
	}
	items, _, err := c.Feed(ctx, chat.HomeSkeleton{S: c}, viewer, "", 50)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range items {
		home = append(home, it.Message.Uri)
	}
	return history, home
}

func TestReportAndTakedown(t *testing.T) {
	ctx := context.Background()
	s, c, hidden := fixture(t)

	// Refusals.
	for name, tc := range map[string]struct {
		caller syntax.DID
		r      Report
		want   error
	}{
		"own message":     {erin, Report{Space: space, Message: erinMsg, Reason: "spam"}, ErrSelf},
		"non-member":      {carol, Report{Space: space, Message: daveMsg, Reason: "spam"}, ErrGroupNotFound},
		"bad reason":      {erin, Report{Space: space, Message: daveMsg, Reason: "rude"}, ErrInvalid},
		"no such message": {erin, Report{Space: space, Message: space + "/x", Reason: "spam"}, ErrMessageNotFound},
	} {
		if err := s.CreateReport(ctx, tc.caller, tc.r); !errors.Is(err, tc.want) {
			t.Errorf("%s: err = %v, want %v", name, err, tc.want)
		}
	}

	// erin reports dave's message twice (the second replaces the first);
	// owner reports nothing of his own.
	if err := s.CreateReport(ctx, erin, Report{Space: space, Message: daveMsg, Reason: "spam"}); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateReport(ctx, erin, Report{Space: space, Message: daveMsg, Reason: "harassment", Note: " mean "}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Reports(ctx, erin, space); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member reading reports: err = %v, want ErrNotOwner", err)
	}
	reps, err := s.Reports(ctx, owner, space)
	if err != nil {
		t.Fatal(err)
	}
	if len(reps) != 1 || reps[0].Reason != "harassment" || reps[0].Note == nil || *reps[0].Note != "mean" ||
		reps[0].Reporter.Did != erin.String() || reps[0].Message.Uri != daveMsg || reps[0].Message.Text != "text" {
		t.Fatalf("reports = %+v; want erin's latest report on dave's message", reps)
	}

	// Only the owner takes down.
	if err := s.Takedown(ctx, erin, space, daveMsg); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member taking down: err = %v", err)
	}
	if err := s.Takedown(ctx, owner, space, daveMsg); err != nil {
		t.Fatal(err)
	}
	if err := s.Takedown(ctx, owner, space, daveMsg); err != nil {
		t.Fatalf("again: %v", err)
	}
	if !slices.Equal(*hidden, []string{daveMsg}) {
		t.Fatalf("hidden = %v; want one live delete", *hidden)
	}
	for _, viewer := range []syntax.DID{owner, dave, erin} {
		history, home := visible(t, c, viewer)
		if slices.Contains(history, daveMsg) || slices.Contains(home, daveMsg) || len(history) != 2 || len(home) != 2 {
			t.Fatalf("%s sees history %v, home %v; want the two others only", viewer, history, home)
		}
	}
	if v, err := c.View(ctx, daveMsg); err != nil || v != nil {
		t.Fatalf("View = %+v, %v; want nil", v, err)
	}
	if reps, _ := s.Reports(ctx, owner, space); len(reps) != 0 {
		t.Fatalf("reports after takedown = %+v; want none open", reps)
	}
	if err := s.CreateReport(ctx, erin, Report{Space: space, Message: daveMsg, Reason: "spam"}); !errors.Is(err, ErrMessageNotFound) {
		t.Fatalf("reporting a taken-down message: err = %v", err)
	}
	if err := s.Takedown(ctx, owner, space, space+"/nope"); !errors.Is(err, ErrMessageNotFound) {
		t.Fatalf("taking down nothing: err = %v", err)
	}
}

func TestDismiss(t *testing.T) {
	ctx := context.Background()
	s, c, hidden := fixture(t)
	if err := s.CreateReport(ctx, dave, Report{Space: space, Message: erinMsg, Reason: "other"}); err != nil {
		t.Fatal(err)
	}
	if err := s.DismissReports(ctx, dave, space, erinMsg); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member dismissing: err = %v", err)
	}
	if err := s.DismissReports(ctx, owner, space, erinMsg); err != nil {
		t.Fatal(err)
	}
	if reps, _ := s.Reports(ctx, owner, space); len(reps) != 0 || len(*hidden) != 0 {
		t.Fatalf("reports %+v, hidden %v; want none, nothing hidden", reps, *hidden)
	}
	if history, _ := visible(t, c, dave); !slices.Contains(history, erinMsg) {
		t.Fatal("a dismissed report hid the message")
	}
}

// A moderator acts on reports in any group without being in it, and
// hears about each new report.
func TestModerator(t *testing.T) {
	ctx := context.Background()
	s, _, hidden := fixture(t)
	var notices []Notice
	s.Reported = func(_ context.Context, n Notice) { notices = append(notices, n) }
	if err := s.CreateReport(ctx, erin, Report{Space: space, Message: daveMsg, Reason: "spam"}); err != nil {
		t.Fatal(err)
	}
	if len(notices) != 1 || !reflect.DeepEqual(notices[0], Notice{Space: space, Group: "G", Reason: "spam", Text: "text"}) {
		t.Fatalf("notices = %+v", notices)
	}
	if _, err := s.Reports(ctx, carol, space); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("non-member reading reports: err = %v, want ErrGroupNotFound", err)
	}
	s.Moderators = []string{carol.String()}
	reps, err := s.Reports(ctx, carol, space)
	if err != nil || len(reps) != 1 || reps[0].Message.Uri != daveMsg {
		t.Fatalf("moderator's reports = %+v, %v", reps, err)
	}
	if err := s.Takedown(ctx, carol, space, daveMsg); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(*hidden, []string{daveMsg}) {
		t.Fatalf("hidden = %v", *hidden)
	}
	if err := s.CreateReport(ctx, dave, Report{Space: space, Message: erinMsg, Reason: "other"}); err != nil {
		t.Fatal(err)
	}
	if err := s.DismissReports(ctx, carol, space, erinMsg); err != nil {
		t.Fatal(err)
	}
	if reps, _ := s.Reports(ctx, carol, space); len(reps) != 0 {
		t.Fatalf("reports left = %+v", reps)
	}
	if _, err := s.Reports(ctx, carol, space+"x"); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("no such group: err = %v", err)
	}
}

func TestBlocks(t *testing.T) {
	ctx := context.Background()
	s, c, _ := fixture(t)
	if err := s.Block(ctx, erin, erin.String()); !errors.Is(err, ErrSelf) {
		t.Fatalf("blocking yourself: err = %v", err)
	}
	if err := s.Block(ctx, erin, "nope"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("blocking a non-DID: err = %v", err)
	}
	if err := s.Block(ctx, erin, dave.String()); err != nil {
		t.Fatal(err)
	}
	if err := s.Block(ctx, erin, dave.String()); err != nil {
		t.Fatalf("again: %v", err)
	}
	history, home := visible(t, c, erin)
	if slices.Contains(history, daveMsg) || slices.Contains(home, daveMsg) || len(history) != 2 {
		t.Fatalf("erin sees %v / %v; want dave's message hidden", history, home)
	}
	if history, _ := visible(t, c, dave); len(history) != 3 {
		t.Fatalf("dave sees %v; blocking him must not change his view", history)
	}
	if history, _ := visible(t, c, owner); len(history) != 3 {
		t.Fatalf("owner sees %v; erin's block is hers alone", history)
	}
	blocks, err := s.Blocks(ctx, erin)
	if err != nil || len(blocks) != 1 || blocks[0].Subject.Did != dave.String() {
		t.Fatalf("blocks = %+v, %v", blocks, err)
	}
	if err := s.Unblock(ctx, erin, dave.String()); err != nil {
		t.Fatal(err)
	}
	if history, _ := visible(t, c, erin); len(history) != 3 {
		t.Fatalf("after unblocking erin sees %v", history)
	}
	if blocks, _ := s.Blocks(ctx, erin); len(blocks) != 0 {
		t.Fatalf("blocks after unblock = %+v", blocks)
	}
}

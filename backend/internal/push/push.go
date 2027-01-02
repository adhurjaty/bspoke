// Package push registers devices and sends a push for each new message
// (M4 T1, T2) through Expo's push service, which fronts FCM and APNs.
//
// Spike S1 (docs/M4.md) found what this relies on: a send returns a ticket
// per message in well under a second; a token Expo doesn't know fails in its
// ticket with DeviceNotRegistered, but a token whose app was uninstalled
// only fails in its receipt, a few seconds later. Either way the token is
// dropped.
package push

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/indexer"
	"github.com/adhurjaty/bspoke/backend/internal/profiles"
)

const (
	// DefaultURL is Expo's push API.
	DefaultURL = "https://exp.host/--/api/v2/push/"
	// maxAge: older messages are a replay or a rejoin's backfill, not news.
	maxAge = 2 * time.Minute
	// batchSize is Expo's limit of messages per send request.
	batchSize    = 100
	bodyRunes    = 150
	queueSize    = 256
	retryAfter   = 2 * time.Second
	receiptAfter = 15 * time.Second
	channelID    = "messages" // the app creates it (app/src/lib/push.ts)
)

var (
	// ErrInvalid wraps bad parameters.
	ErrInvalid = errors.New("invalid request")
	tokenRE    = regexp.MustCompile(`^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$`)
)

// Handles resolves DIDs to verified handles ("" when one doesn't verify).
type Handles interface {
	Handle(ctx context.Context, did syntax.DID) string
}

// Service stores push tokens and sends pushes. Run must be running for
// Notify's pushes to go out.
type Service struct {
	DB      *pgxpool.Pool
	Handles Handles // nil names senders "Someone"
	// Profiles names senders by their alias first (M8-D5).
	Profiles *profiles.Service
	// Active reports whether a member has the app in the foreground (the
	// live hub); they get the message live instead. nil pushes everyone.
	Active func(did string) bool
	URL    string       // default DefaultURL
	HTTP   *http.Client // default: 15 s timeout
	// Now is the clock (tests); default time.Now.
	Now func() time.Time

	queue chan indexer.Change
	ctx   context.Context // Start's, for Alert
	stats stats
}

// Stats counts what happened to pushes since the backend started (for
// /health, M5 T3). Tokens of uninstalled apps are expected and only
// counted in TokensDropped; the rest are failures worth a look.
type Stats struct {
	Sent          int64 `json:"sent"`          // accepted by Expo
	NotAccepted   int64 `json:"notAccepted"`   // refused by Expo, other than a stale token
	NotDelivered  int64 `json:"notDelivered"`  // a receipt said it failed, other than a stale token
	ReceiptErrors int64 `json:"receiptErrors"` // receipts couldn't be fetched
	SendErrors    int64 `json:"sendErrors"`    // a send failed outright (after its retry)
	QueueDropped  int64 `json:"queueDropped"`  // the queue was full
	TokensDropped int64 `json:"tokensDropped"` // apps uninstalled or signed out
}

type stats struct {
	sent, notAccepted, notDelivered, receiptErrors, sendErrors, queueDropped, tokensDropped atomic.Int64
}

// Stats returns the counts so far.
func (s *Service) Stats() Stats {
	c := &s.stats
	return Stats{
		Sent: c.sent.Load(), NotAccepted: c.notAccepted.Load(), NotDelivered: c.notDelivered.Load(),
		ReceiptErrors: c.receiptErrors.Load(), SendErrors: c.sendErrors.Load(),
		QueueDropped: c.queueDropped.Load(), TokensDropped: c.tokensDropped.Load(),
	}
}

// Register stores a device's token for caller, taking it over from any
// account that registered it before.
func (s *Service) Register(ctx context.Context, caller syntax.DID, token, platform string) error {
	if !tokenRE.MatchString(token) {
		return fmt.Errorf("%w: not an Expo push token", ErrInvalid)
	}
	if platform != "android" && platform != "ios" {
		return fmt.Errorf("%w: platform must be android or ios", ErrInvalid)
	}
	_, err := s.DB.Exec(ctx, `
		INSERT INTO push_tokens (token, did, platform) VALUES ($1, $2, $3)
		ON CONFLICT (token) DO UPDATE SET did = EXCLUDED.did, platform = EXCLUDED.platform, updated_at = now()`,
		token, caller.String(), platform)
	return err
}

// Unregister drops caller's token (a no-op if they don't have it).
func (s *Service) Unregister(ctx context.Context, caller syntax.DID, token string) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM push_tokens WHERE token = $1 AND did = $2`, token, caller.String())
	return err
}

// Notify queues the new messages among the indexer's changes. It never
// blocks (it runs on the indexer's goroutine): when the queue is full, the
// pushes are dropped and logged.
func (s *Service) Notify(_ context.Context, changes []indexer.Change) {
	for _, c := range changes {
		if c.Op != "create" || c.Backfill {
			continue // edits and deletes don't push, nor messages recovered long after
		}
		select {
		case s.queue <- c:
		default:
			s.stats.queueDropped.Add(1)
			slog.Warn("push: queue full; push dropped", "uri", c.URI)
		}
	}
}

// Start makes the queue; call it before handing Notify to the indexer.
func (s *Service) Start(ctx context.Context) {
	s.queue = make(chan indexer.Change, queueSize)
	s.ctx = ctx
	go s.run(ctx)
}

func (s *Service) run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case c := <-s.queue:
			if err := s.push(ctx, c); err != nil && ctx.Err() == nil {
				s.stats.sendErrors.Add(1)
				slog.Error("push: failed", "uri", c.URI, "err", err)
			}
		}
	}
}

// Alert pushes a notice to every device of dids (the moderators, for a new
// report) in the background; it never blocks.
func (s *Service) Alert(dids []string, title, body string, data map[string]string) {
	if len(dids) == 0 {
		return
	}
	parent := s.ctx
	if parent == nil {
		parent = context.Background()
	}
	go func() {
		ctx, cancel := context.WithTimeout(parent, time.Minute)
		defer cancel()
		if err := s.alert(ctx, dids, title, body, data); err != nil && parent.Err() == nil {
			s.stats.sendErrors.Add(1)
			slog.Error("push: alert failed", "err", err)
		}
	}()
}

func (s *Service) alert(ctx context.Context, dids []string, title, body string, data map[string]string) error {
	rows, err := s.DB.Query(ctx, `SELECT token FROM push_tokens WHERE did = ANY($1)`, dids)
	if err != nil {
		return err
	}
	tokens, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	var msgs []Message
	for _, t := range tokens {
		msgs = append(msgs, Message{
			To: t, Title: title, Body: truncate(body, bodyRunes), Data: data,
			ChannelID: channelID, Priority: "high", Sound: "default",
		})
	}
	for start := 0; start < len(msgs); start += batchSize {
		if err := s.send(ctx, msgs[start:min(start+batchSize, len(msgs))]); err != nil {
			return err
		}
	}
	return nil
}

// Message is one push for Expo's API.
type Message struct {
	To        string            `json:"to"`
	Title     string            `json:"title"`
	Body      string            `json:"body"`
	Data      map[string]string `json:"data"`
	ChannelID string            `json:"channelId"`
	Priority  string            `json:"priority"`
	Sound     string            `json:"sound"`
}

// push sends one new message to the group's members who should hear of it.
func (s *Service) push(ctx context.Context, c indexer.Change) error {
	var author, space, topic, text, groupID, groupName string
	var parentName *string
	var sent time.Time
	var images []byte
	err := s.DB.QueryRow(ctx, `
		SELECT m.author_did, m.space, m.topic, m.text, m.images, m.sent_at, g.id, g.name, p.name
		FROM messages m JOIN groups g ON g.space_uri = m.space LEFT JOIN groups p ON p.id = g.parent_id
		WHERE m.uri = $1 AND m.deleted_at IS NULL AND m.taken_down_at IS NULL`, c.URI).
		Scan(&author, &space, &topic, &text, &images, &sent, &groupID, &groupName, &parentName)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // deleted or taken down already
	}
	if err != nil {
		return err
	}
	if s.now().Sub(sent) > maxAge {
		return nil
	}
	topicName := topic
	if err := s.DB.QueryRow(ctx, `SELECT name FROM topics WHERE group_id = $1 AND slug = $2`, groupID, topic).Scan(&topicName); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	// Current members with a device, minus the author and anyone who
	// blocked them.
	rows, err := s.DB.Query(ctx, `
		SELECT t.token, t.did FROM push_tokens t
		JOIN group_members m ON m.did = t.did AND m.group_id = $1 AND m.left_at IS NULL
		WHERE t.did <> $2
		  AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_did = t.did AND b.subject_did = $2)`, groupID, author)
	if err != nil {
		return err
	}
	type device struct{ token, did string }
	devices, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (device, error) {
		var d device
		return d, r.Scan(&d.token, &d.did)
	})
	if err != nil {
		return err
	}
	title := groupName
	if parentName != nil {
		title = *parentName + " › " + groupName
	}
	title += " · #" + topicName
	sender := "Someone"
	if a := s.Profiles.Name(ctx, author); a != "" {
		sender = a
	} else if s.Handles != nil {
		if h := s.Handles.Handle(ctx, syntax.DID(author)); h != "" {
			sender = strings.TrimSuffix(h, ".bspoke.social")
		}
	}
	if strings.TrimSpace(text) == "" {
		text = ImagesLabel(images)
	}
	body := sender + ": " + truncate(text, bodyRunes)
	var msgs []Message
	for _, d := range devices {
		if s.Active != nil && s.Active(d.did) {
			continue
		}
		msgs = append(msgs, Message{
			To: d.token, Title: title, Body: body, Data: map[string]string{"space": space, "topic": topic, "uri": c.URI}, // uri: the app opens at the message (M11 T11)
			ChannelID: channelID, Priority: "high", Sound: "default",
		})
	}
	for start := 0; start < len(msgs); start += batchSize {
		end := min(start+batchSize, len(msgs))
		if err := s.send(ctx, msgs[start:end]); err != nil {
			return err
		}
	}
	return nil
}

type ticket struct {
	Status  string `json:"status"`
	ID      string `json:"id"`
	Message string `json:"message"`
	Details struct {
		Error string `json:"error"`
	} `json:"details"`
}

// send posts one batch, retrying once, drops tokens Expo rejects, and
// checks the receipts later.
func (s *Service) send(ctx context.Context, msgs []Message) error {
	var out struct{ Data []ticket }
	err := s.post(ctx, "send", msgs, &out)
	if err != nil {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(retryAfter):
		}
		err = s.post(ctx, "send", msgs, &out)
	}
	if err != nil {
		return err
	}
	if len(out.Data) != len(msgs) {
		return fmt.Errorf("expo returned %d tickets for %d messages", len(out.Data), len(msgs))
	}
	pending := map[string]string{} // ticket id → token
	for i, t := range out.Data {
		switch {
		case t.Status == "ok":
			s.stats.sent.Add(1)
			pending[t.ID] = msgs[i].To
		case t.Details.Error == "DeviceNotRegistered":
			s.drop(ctx, msgs[i].To)
		default:
			s.stats.notAccepted.Add(1)
			slog.Warn("push: not accepted", "error", t.Details.Error, "message", t.Message)
		}
	}
	if len(pending) > 0 {
		go s.checkReceipts(ctx, pending)
	}
	return nil
}

// checkReceipts drops tokens whose receipts say the app is gone.
func (s *Service) checkReceipts(ctx context.Context, pending map[string]string) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(receiptAfter):
	}
	s.checkReceiptsNow(ctx, pending)
}

func (s *Service) checkReceiptsNow(ctx context.Context, pending map[string]string) {
	ids := make([]string, 0, len(pending))
	for id := range pending {
		ids = append(ids, id)
	}
	var out struct{ Data map[string]ticket }
	if err := s.post(ctx, "getReceipts", map[string][]string{"ids": ids}, &out); err != nil {
		s.stats.receiptErrors.Add(1)
		slog.Warn("push: receipts", "err", err)
		return
	}
	for id, r := range out.Data {
		switch {
		case r.Status == "ok":
		case r.Details.Error == "DeviceNotRegistered":
			s.drop(ctx, pending[id])
		default:
			s.stats.notDelivered.Add(1)
			slog.Warn("push: not delivered", "error", r.Details.Error, "message", r.Message)
		}
	}
}

func (s *Service) drop(ctx context.Context, token string) {
	if _, err := s.DB.Exec(ctx, `DELETE FROM push_tokens WHERE token = $1`, token); err != nil {
		slog.Error("push: dropping token", "err", err)
		return
	}
	s.stats.tokensDropped.Add(1)
	slog.Info("push: dropped an unregistered token")
}

func (s *Service) post(ctx context.Context, method string, in, out any) error {
	b, err := json.Marshal(in)
	if err != nil {
		return err
	}
	url := s.URL
	if url == "" {
		url = DefaultURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url+method, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	client := s.HTTP
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("expo %s: HTTP %d", method, resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// ImagesLabel says what a message with no text holds, from its stored
// images (messages.images): "Photo", "2 photos", "GIF" or "2 GIFs". The app
// says the same on Home (imagesSummary).
func ImagesLabel(stored []byte) string {
	var images []struct {
		MimeType string `json:"mimeType"`
	}
	if len(stored) == 0 || json.Unmarshal(stored, &images) != nil || len(images) == 0 {
		return ""
	}
	gifs := 0
	for _, i := range images {
		if i.MimeType == "image/gif" {
			gifs++
		}
	}
	switch {
	case gifs == len(images) && gifs == 1:
		return "GIF"
	case gifs == len(images):
		return fmt.Sprintf("%d GIFs", gifs)
	case len(images) == 1:
		return "Photo"
	default:
		return fmt.Sprintf("%d photos", len(images))
	}
}

func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:n-1])) + "…"
}

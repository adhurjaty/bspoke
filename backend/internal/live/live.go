// Package live pushes message changes to members' apps over a WebSocket
// (M3 T4, decision D1).
//
// Protocol, on GET /ws (JSON text frames):
//
//	client → {"type":"auth","token":"<service auth JWT>"}   first frame, within 10 s
//	server → {"type":"ready"}
//	client → {"type":"presence","active":true|false}   when the app comes to the foreground or leaves it
//	server → {"type":"message","op":"create"|"update"|"delete","space":…,"uri":…,"message":<messageView>}
//	server → {"type":"ping"}   every 30 s, so the app can tell a dead socket from a quiet one
//
// The token is a service-auth token for social.bspoke.chat.getMessages: a
// live feed reads the same messages, and reusing that method saves another
// OAuth scope. It's checked once, at connect. "message" is absent on
// deletes. A client that falls behind is disconnected; after any reconnect
// the app refetches history, since nothing is replayed.
//
// Presence (decision M4-D3): a socket can outlive the app's time in the
// foreground, so the app says when it goes to the background and back. A
// socket counts as active from connect until it says otherwise; the push
// sender skips members with an active socket (Active). Messages from an
// author someone has blocked aren't sent to them.
package live

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/adhurjaty/bspoke/backend/internal/indexer"
	"github.com/adhurjaty/bspoke/backend/internal/ratelimit"
	"github.com/adhurjaty/bspoke/backend/internal/serviceauth"
	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

const (
	authLXM     = syntax.NSID("social.bspoke.chat.getMessages")
	authTimeout = 10 * time.Second
	pingEvery   = 30 * time.Second
	writeWait   = 10 * time.Second
	queueSize   = 64
)

// Views hydrates a message for members (chat.Service).
type Views interface {
	View(ctx context.Context, uri string) (*bspoke.ChatDefs_MessageView, error)
}

// Hub tracks connected members and fans changes out to them.
type Hub struct {
	DB        *pgxpool.Pool
	Views     Views
	Validator serviceauth.Validator
	Policy    serviceauth.HostPolicy // nil allows every host
	// AuthLimit refuses clients that sent too many bad tokens (nil: none).
	AuthLimit serviceauth.FailureLimiter
	// Origins are allowed browser origins (apps send none); nil allows only
	// same-origin browsers.
	Origins []string

	mu      sync.Mutex
	clients map[*client]struct{}
}

type client struct {
	did    string
	send   chan []byte
	gone   chan struct{} // closed when the hub drops a slow client
	once   sync.Once
	active atomic.Bool // the app is in the foreground
}

// Event is a frame the server sends.
type Event struct {
	Type    string                       `json:"type"`
	Op      string                       `json:"op,omitempty"`
	Space   string                       `json:"space,omitempty"`
	URI     string                       `json:"uri,omitempty"`
	Message *bspoke.ChatDefs_MessageView `json:"message,omitempty"`
}

// Publish sends indexer changes to the members of each change's space. It
// fits indexer.Config.OnChange.
func (h *Hub) Publish(ctx context.Context, changes []indexer.Change) {
	for _, c := range changes {
		ev := Event{Type: "message", Op: c.Op, Space: c.Space, URI: c.URI}
		if c.Op != "delete" {
			v, err := h.Views.View(ctx, c.URI)
			if err != nil {
				slog.Error("live: message view", "uri", c.URI, "err", err)
				continue
			}
			if v == nil {
				ev.Op = "delete" // deleted again by a later event in the batch
			}
			ev.Message = v
		}
		frame, err := json.Marshal(ev)
		if err != nil {
			continue
		}
		members, err := h.members(ctx, c.Space)
		if err != nil {
			slog.Error("live: members", "space", c.Space, "err", err)
			continue
		}
		if err := h.dropBlockers(ctx, members, c.Author); err != nil {
			slog.Error("live: blocks", "author", c.Author, "err", err)
			continue
		}
		h.fanOut(members, frame)
	}
}

// Hide tells members' apps a message is gone (an owner's takedown). It fits
// moderation.Service.Hidden.
func (h *Hub) Hide(ctx context.Context, space, uri string) {
	h.Publish(ctx, []indexer.Change{{Op: "delete", Space: space, URI: uri}})
}

// Refresh sends a message again (an update) after something about it
// changed outside the stream, such as its reactions on an account deletion.
// author is the message's author, so their blockers are left out.
func (h *Hub) Refresh(ctx context.Context, space, uri, author string) {
	h.Publish(ctx, []indexer.Change{{Op: "update", Space: space, URI: uri, Author: author}})
}

// Active reports whether did has the app open in the foreground on some
// socket.
func (h *Hub) Active(did string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		if c.did == did && c.active.Load() {
			return true
		}
	}
	return false
}

// dropBlockers removes the members who blocked author.
func (h *Hub) dropBlockers(ctx context.Context, members map[string]bool, author string) error {
	if author == "" {
		return nil
	}
	rows, err := h.DB.Query(ctx, `SELECT blocker_did FROM blocks WHERE subject_did = $1`, author)
	if err != nil {
		return err
	}
	blockers, err := pgx.CollectRows(rows, pgx.RowTo[string])
	for _, b := range blockers {
		delete(members, b)
	}
	return err
}

func (h *Hub) members(ctx context.Context, space string) (map[string]bool, error) {
	rows, err := h.DB.Query(ctx, `
		SELECT m.did FROM group_members m JOIN groups g ON g.id = m.group_id
		WHERE g.space_uri = $1 AND m.left_at IS NULL`, space)
	if err != nil {
		return nil, err
	}
	dids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	out := make(map[string]bool, len(dids))
	for _, d := range dids {
		out[d] = true
	}
	return out, err
}

func (h *Hub) fanOut(members map[string]bool, frame []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		if !members[c.did] {
			continue
		}
		select {
		case c.send <- frame:
		default:
			h.dropLocked(c) // too far behind: it reconnects and refetches
		}
	}
}

func (h *Hub) add(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.clients == nil {
		h.clients = map[*client]struct{}{}
	}
	h.clients[c] = struct{}{}
}

func (h *Hub) remove(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.clients, c)
}

func (h *Hub) dropLocked(c *client) {
	delete(h.clients, c)
	c.once.Do(func() { close(c.gone) })
}

// Connected reports how many sockets are open (for logs and tests).
func (h *Hub) Connected() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients)
}

// ServeHTTP upgrades GET /ws and serves one member's feed.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h.AuthLimit != nil && h.AuthLimit.Blocked(r) {
		ratelimit.WriteTooMany(w)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: h.Origins})
	if err != nil {
		return // Accept wrote the response
	}
	defer conn.CloseNow()
	ctx := r.Context()

	did, err := h.authenticate(ctx, conn)
	if err != nil {
		slog.InfoContext(ctx, "live: auth refused", "err", err)
		if h.AuthLimit != nil {
			h.AuthLimit.Failed(r)
		}
		conn.Close(websocket.StatusPolicyViolation, "authentication failed")
		return
	}
	c := &client{did: did.String(), send: make(chan []byte, queueSize), gone: make(chan struct{})}
	c.active.Store(true)
	h.add(c)
	started := time.Now()
	slog.InfoContext(ctx, "live: connected", "did", did, "open", h.Connected())
	defer func() {
		h.remove(c)
		slog.InfoContext(ctx, "live: disconnected", "did", did, "after", time.Since(started).Round(time.Second))
	}()
	if err := write(ctx, conn, []byte(`{"type":"ready"}`)); err != nil {
		return
	}

	// After auth the client only sends presence; reading also keeps control
	// frames (pongs, close) flowing and tells us when it goes away.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		defer cancel()
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var msg struct {
				Type   string
				Active *bool
			}
			if json.Unmarshal(data, &msg) == nil && msg.Type == "presence" && msg.Active != nil {
				c.active.Store(*msg.Active)
			}
		}
	}()
	ping := time.NewTicker(pingEvery)
	defer ping.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-c.gone:
			conn.Close(websocket.StatusTryAgainLater, "too far behind; reconnect")
			return
		case frame := <-c.send:
			if err := write(ctx, conn, frame); err != nil {
				return
			}
		case <-ping.C:
			// An app-visible ping (control frames aren't visible to app
			// code), then a control ping to find dead clients.
			if err := write(ctx, conn, []byte(`{"type":"ping"}`)); err != nil {
				return
			}
			pctx, cancel := context.WithTimeout(ctx, writeWait)
			err := conn.Ping(pctx)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func (h *Hub) authenticate(ctx context.Context, conn *websocket.Conn) (syntax.DID, error) {
	actx, cancel := context.WithTimeout(ctx, authTimeout)
	defer cancel()
	conn.SetReadLimit(16 << 10)
	_, data, err := conn.Read(actx)
	if err != nil {
		return "", err
	}
	var msg struct{ Type, Token string }
	if err := json.Unmarshal(data, &msg); err != nil || msg.Type != "auth" || msg.Token == "" {
		return "", errors.New("first frame must be auth")
	}
	lxm := authLXM
	did, err := h.Validator.Validate(actx, msg.Token, &lxm)
	if err != nil {
		return "", err
	}
	if h.Policy != nil {
		if err := h.Policy(actx, did); err != nil {
			return "", err
		}
	}
	return did, nil
}

func write(ctx context.Context, conn *websocket.Conn, frame []byte) error {
	wctx, cancel := context.WithTimeout(ctx, writeWait)
	defer cancel()
	return conn.Write(wctx, websocket.MessageText, frame)
}

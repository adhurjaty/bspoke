import { AppState } from 'react-native';

import { API_URL, serviceAuth, type MessageView } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';

/** A change pushed by the backend (see backend/internal/live). */
export type LiveEvent = {
  type: 'message';
  op: 'create' | 'update' | 'delete';
  space: string;
  uri: string;
  message?: MessageView; // absent on deletes
};

/**
 * connected: the socket is up and authenticated.
 * resumed: connected again after a drop; events in between were missed, so
 * screens refetch what they show.
 */
export type LiveStatus = 'connecting' | 'connected' | 'disconnected';

type Listener = (ev: LiveEvent) => void;
type StatusListener = (status: LiveStatus, resumed: boolean) => void;

const WS_URL = API_URL.replace(/^http/, 'ws') + '/ws';
const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
// Read with the same method as message history (the backend checks it).
const AUTH_LXM = 'social.bspoke.chat.getMessages';
// The server sends a frame at least every 30 s ({"type":"ping"} when
// there's nothing else). Silence this long means the socket is dead even if
// it never closed: half-open after sleep, a network change or a redeploy.
const STALE_MS = 75_000;
// Back in the foreground after this much silence, don't wait: reconnect.
const RESUME_STALE_MS = 45_000;

/**
 * One WebSocket to the backend for the signed-in user. It reconnects with
 * backoff, and right away when the app comes back to the foreground.
 */
class LiveConnection {
  status: LiveStatus = 'disconnected';
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<StatusListener>();
  private backoff = MIN_BACKOFF_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private everConnected = false;
  private dialing = false; // between connect() and the socket existing
  private stopped = false;
  private lastFrameAt = 0;
  private appState = AppState.addEventListener('change', (s) => {
    // The backend pushes only to people without the app in the foreground
    // (M4-D3), and a socket can outlive our time there.
    this.sendPresence();
    if (s !== 'active') return;
    if (this.ws && Date.now() - this.lastFrameAt > RESUME_STALE_MS) this.drop();
    if (this.status === 'disconnected') this.reconnectNow();
  });
  private watchdog = setInterval(() => {
    if (this.ws && Date.now() - this.lastFrameAt > STALE_MS) {
      this.drop();
      this.retry();
    }
  }, 15_000);

  constructor(private session: AppSession) {
    this.connect();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /**
   * Reconnects now if the socket is down: another request just got through,
   * so the connection is back and the backoff would only make us wait.
   */
  nudge() {
    if (this.status === 'disconnected' && !this.stopped) this.reconnectNow();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.watchdog);
    this.appState.remove();
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }

  private sendPresence() {
    if (this.status !== 'connected' || !this.ws) return;
    try {
      this.ws.send(JSON.stringify({ type: 'presence', active: AppState.currentState === 'active' }));
    } catch {}
  }

  private setStatus(status: LiveStatus, resumed = false) {
    this.status = status;
    for (const fn of this.statusListeners) fn(status, resumed);
  }

  // Abandons the current socket without waiting for it to close.
  private drop() {
    const ws = this.ws;
    this.ws = null; // its onclose then does nothing
    this.setStatus('disconnected');
    try {
      ws?.close();
    } catch {}
  }

  private reconnectNow() {
    if (this.timer) clearTimeout(this.timer);
    this.backoff = MIN_BACKOFF_MS;
    this.connect();
  }

  private async connect() {
    if (this.stopped || this.ws || this.dialing) return;
    this.dialing = true;
    this.timer = null;
    this.setStatus('connecting');
    let token: string;
    try {
      token = await serviceAuth(this.session, AUTH_LXM);
    } catch {
      this.dialing = false;
      return this.retry();
    }
    this.dialing = false;
    if (this.stopped) return;
    const ws = new WebSocket(WS_URL);
    this.ws = ws;
    let connectedAt = 0;
    this.lastFrameAt = Date.now();
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
    ws.onmessage = (e) => {
      this.lastFrameAt = Date.now();
      let ev: { type?: string };
      try {
        ev = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (ev.type === 'ready') {
        connectedAt = Date.now();
        const resumed = this.everConnected;
        this.everConnected = true;
        this.setStatus('connected', resumed);
        // The server assumes active; say so if we connected in the background.
        if (AppState.currentState !== 'active') this.sendPresence();
      } else if (ev.type === 'message') {
        for (const fn of this.listeners) fn(ev as LiveEvent);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      // A connection that lasted a while starts the backoff over.
      if (connectedAt && Date.now() - connectedAt > MAX_BACKOFF_MS) this.backoff = MIN_BACKOFF_MS;
      this.retry();
    };
    ws.onerror = () => {}; // onclose follows
  }

  private retry() {
    this.ws = null;
    this.setStatus('disconnected');
    if (this.stopped) return;
    this.timer = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
  }
}

let current: { did: string; conn: LiveConnection } | null = null;

/** Starts (or keeps) the live connection for session; null stops it. */
export function setLiveSession(session: AppSession | null) {
  if (current && current.did === session?.did) return;
  current?.conn.stop();
  current = session ? { did: session.did, conn: new LiveConnection(session) } : null;
}

/** The current live connection, if signed in. */
export function live(): LiveConnection | null {
  return current?.conn ?? null;
}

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
  private appState = AppState.addEventListener('change', (s) => {
    if (s === 'active' && this.status === 'disconnected') this.reconnectNow();
  });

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

  stop() {
    this.stopped = true;
    this.appState.remove();
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }

  private setStatus(status: LiveStatus, resumed = false) {
    this.status = status;
    for (const fn of this.statusListeners) fn(status, resumed);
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
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
    ws.onmessage = (e) => {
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

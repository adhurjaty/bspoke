import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { getMessages, type MessageView } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { newMessage, sendMessage } from '@/lib/chat';
import { apiErrorMessage } from '@/lib/errors';
import { live } from '@/lib/live';

/** How long a sent message waits for the backend before it's marked delayed. */
const CONFIRM_TIMEOUT_MS = 60_000;
// Live updates push changes; polling is the fallback (D1). While the socket
// is down: quickly while one of our messages waits for confirmation, slowly
// otherwise. While it's up, only a slow safety net for missed confirmations.
const POLL_PENDING_MS = 2_000;
const POLL_IDLE_MS = 15_000;
const POLL_LIVE_PENDING_MS = 10_000;
const POLL_LIVE_IDLE_MS = 60_000;

/**
 * A message of ours that the backend hasn't confirmed yet.
 * - sending: the PDS hasn't answered
 * - sent: the PDS accepted it ("Sent"); waiting for the indexer
 * - delayed: sent, but not confirmed after 60 s
 * - failed: the PDS refused it, or the request failed (can retry)
 */
export type Outgoing = {
  id: string;
  text: string;
  createdAt: string;
  state: 'sending' | 'sent' | 'delayed' | 'failed';
  uri?: string;
  sentAt?: number;
  error?: string;
};

export type Chat = {
  messages: MessageView[] | null;
  outgoing: Outgoing[];
  error: string | null;
  refreshing: boolean;
  refresh: () => Promise<void>;
  loadOlder: () => Promise<void>;
  send: (text: string) => string | null;
  retry: (id: string) => void;
};

/** A topic's messages, newest first, and sending to it. */
export function useChat(session: AppSession | null, space: string, topic: string): Chat {
  const [messages, setMessages] = useState<MessageView[] | null>(null);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const older = useRef<{ cursor?: string; loading: boolean; done: boolean }>({ loading: false, done: false });
  const outgoingRef = useRef(outgoing);
  useEffect(() => {
    outgoingRef.current = outgoing;
  }, [outgoing]);

  // Fetches the newest page and merges it in; confirms outgoing messages
  // that have arrived.
  const loadNewest = useCallback(async () => {
    if (!session) return;
    try {
      const page = await getMessages(session, { space, topic });
      setMessages((prev) => merge(prev, page.messages));
      if (!older.current.cursor && !older.current.done) {
        older.current.cursor = page.cursor;
        older.current.done = !page.cursor;
      }
      const arrived = new Set(page.messages.map((m) => m.uri));
      setOutgoing((out) => out.filter((o) => !o.uri || !arrived.has(o.uri)));
      setError(null);
    } catch (e) {
      setError(apiErrorMessage(e, 'load messages'));
    }
  }, [session, space, topic]);

  useFocusEffect(
    useCallback(() => {
      let stop = false;
      let timer: ReturnType<typeof setTimeout>;
      const tick = async () => {
        await loadNewest();
        if (stop) return;
        const waiting = outgoingRef.current.some((o) => o.state === 'sent' || o.state === 'delayed');
        const up = live()?.status === 'connected';
        timer = setTimeout(tick, up ? (waiting ? POLL_LIVE_PENDING_MS : POLL_LIVE_IDLE_MS) : waiting ? POLL_PENDING_MS : POLL_IDLE_MS);
      };
      tick();
      return () => {
        stop = true;
        clearTimeout(timer);
      };
    }, [loadNewest]),
  );

  // Applies pushed changes for this topic, and refetches after a reconnect
  // (events during the gap weren't replayed).
  useFocusEffect(
    useCallback(() => {
      const conn = live();
      if (!conn) return;
      const offEvents = conn.subscribe((ev) => {
        if (ev.space !== space) return;
        if (ev.op === 'delete') {
          setMessages((prev) => prev?.filter((m) => m.uri !== ev.uri) ?? prev);
          return;
        }
        const m = ev.message;
        if (!m || m.topic !== topic) return;
        setMessages((prev) => merge(prev, [m]));
        setOutgoing((out) => out.filter((o) => o.uri !== m.uri));
      });
      const offStatus = conn.onStatus((status, resumed) => {
        if (status === 'connected' && resumed) loadNewest();
      });
      return () => {
        offEvents();
        offStatus();
      };
    }, [space, topic, loadNewest]),
  );

  // Marks sent messages delayed once they've waited too long.
  useEffect(() => {
    const sent = outgoing.filter((o) => o.state === 'sent' && o.sentAt);
    if (sent.length === 0) return;
    const next = Math.min(...sent.map((o) => o.sentAt! + CONFIRM_TIMEOUT_MS)) - Date.now();
    const t = setTimeout(() => {
      const now = Date.now();
      setOutgoing((out) =>
        out.map((o) => (o.state === 'sent' && o.sentAt && now - o.sentAt >= CONFIRM_TIMEOUT_MS ? { ...o, state: 'delayed' } : o)),
      );
    }, Math.max(next, 0));
    return () => clearTimeout(t);
  }, [outgoing]);

  const update = (id: string, patch: Partial<Outgoing>) =>
    setOutgoing((out) => out.map((o) => (o.id === id ? { ...o, ...patch } : o)));

  const write = useCallback(
    async (o: Outgoing) => {
      if (!session) return;
      try {
        // A retry sends the same createdAt as the first attempt.
        const { uri } = await sendMessage(session, space, newMessage(o.text, topic, new Date(o.createdAt)));
        update(o.id, { state: 'sent', uri, sentAt: Date.now(), error: undefined });
      } catch (e) {
        update(o.id, { state: 'failed', error: apiErrorMessage(e, 'send') });
      }
    },
    [session, space, topic],
  );

  /** Sends text; returns an error to show instead if it can't be sent at all. */
  const send = (text: string): string | null => {
    const trimmed = text.trim();
    if (!trimmed) return null;
    try {
      newMessage(trimmed, topic); // validates (length) before it shows as sending
    } catch {
      return 'That message is too long.';
    }
    const o: Outgoing = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      text: trimmed,
      createdAt: new Date().toISOString(),
      state: 'sending',
    };
    setOutgoing((out) => [...out, o]);
    write(o);
    return null;
  };

  const retry = (id: string) => {
    const o = outgoingRef.current.find((x) => x.id === id);
    if (!o || o.state !== 'failed') return;
    update(id, { state: 'sending', error: undefined });
    write({ ...o, state: 'sending' });
  };

  const refresh = async () => {
    setRefreshing(true);
    await loadNewest();
    setRefreshing(false);
  };

  const loadOlder = async () => {
    const o = older.current;
    if (!session || o.loading || o.done || !o.cursor) return;
    o.loading = true;
    try {
      const page = await getMessages(session, { space, topic, cursor: o.cursor });
      setMessages((prev) => merge(prev, page.messages));
      o.cursor = page.cursor;
      o.done = !page.cursor;
    } catch (e) {
      setError(apiErrorMessage(e, 'load older messages'));
    } finally {
      o.loading = false;
    }
  };

  return { messages, outgoing, error, refreshing, refresh, loadOlder, send, retry };
}

// Merges a page into what's loaded (by URI, the page wins), newest first.
function merge(prev: MessageView[] | null, page: MessageView[]): MessageView[] {
  const byUri = new Map((prev ?? []).map((m) => [m.uri, m]));
  for (const m of page) byUri.set(m.uri, m);
  return [...byUri.values()].sort((a, b) =>
    a.sentAt === b.sentAt ? (a.uri < b.uri ? 1 : -1) : a.sentAt < b.sentAt ? 1 : -1,
  );
}

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError, getMessages, type MessageView } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { deleteMessage, deleteReaction, editMessage, messageUri, newMessage, newReaction, sendMessage, sendReaction, withNewText } from '@/lib/chat';
import { apiErrorMessage } from '@/lib/errors';
import { MAX_IMAGES } from '@/lib/image-format';
import { uploadBlob, type Attachment, type BlobJson } from '@/lib/images';
import { live } from '@/lib/live';
import { planToggle, reactionKey, settle, withWanted, type ReactOp, type Wanted } from '@/lib/reactions';
import { nextTid } from '@/lib/tid';

/** How long a sent message waits for the backend before it's marked delayed. */
const CONFIRM_TIMEOUT_MS = 60_000;
// Live updates push changes; polling is the fallback (D1). While the socket
// is down: quickly while one of our messages waits for confirmation, slowly
// otherwise. While it's up, only a slow safety net for missed confirmations.
const POLL_PENDING_MS = 2_000;
const POLL_IDLE_MS = 15_000;
const POLL_LIVE_PENDING_MS = 10_000;
const POLL_LIVE_IDLE_MS = 60_000;
// The live socket down this long (a normal reconnect is quicker) shows "No
// connection", unless a request has got through since.
const OFFLINE_AFTER_MS = 3_000;
// While offline, poll often: a failed request costs nothing, and a good one
// is how we notice the connection is back (the socket may be backing off).
const POLL_OFFLINE_MS = 5_000;
// A queued message whose sends keep failing on the server's side (not the
// connection) turns Failed after this many tries.
const MAX_TRIES = 5;

/**
 * A message of ours that the backend hasn't confirmed yet.
 * - sending: the PDS hasn't answered
 * - queued: no connection (or the server is down); it goes out when the
 *   connection is back
 * - sent: the PDS accepted it ("Sent"); waiting for the indexer
 * - delayed: sent, but not confirmed after 60 s
 * - failed: the PDS refused it (can retry)
 *
 * Its record key is chosen up front, so its URI is known before it's sent:
 * however many times it's retried, it's one message, and it's taken off this
 * list as soon as the backend has it. Its images are uploaded as part of
 * sending it (each try that doesn't have them all yet).
 */
export type Outgoing = {
  id: string;
  text: string;
  images: Attachment[];
  /** The uploaded images, once all of them are (kept for retries). */
  blobs?: BlobJson[];
  createdAt: string;
  state: 'sending' | 'queued' | 'sent' | 'delayed' | 'failed';
  rkey: string;
  uri: string;
  tries: number;
  sentAt?: number;
  error?: string;
};

/**
 * An edit or delete of ours the backend hasn't reported yet. It's shown over
 * the backend's copy until the backend has it, so a poll in between doesn't
 * bring the old text back.
 */
type Change = ({ kind: 'edit'; text: string } | { kind: 'delete' }) & { base: string };

// Which backend version of a message a change was made on.
const version = (m: MessageView) => `${m.cid ?? ''}|${m.editedAt ?? ''}|${m.text}`;

export type Chat = {
  messages: MessageView[] | null;
  outgoing: Outgoing[];
  error: string | null;
  /** No connection to bspoke: the live socket is down, or requests fail. */
  offline: boolean;
  /** Refetching after the connection came back. */
  catchingUp: boolean;
  refreshing: boolean;
  refresh: () => Promise<void>;
  loadOlder: () => Promise<void>;
  /** Sends text and up to MAX_IMAGES prepared images; returns an error to show instead, or null. */
  send: (text: string, images?: Attachment[]) => string | null;
  retry: (id: string) => void;
  /** Gives up on a failed or queued message; false if it's on its way (or gone). */
  discard: (id: string) => boolean;
  /** Edits one of your messages; resolves to an error to show, or null. */
  edit: (m: MessageView, text: string) => Promise<string | null>;
  /** Deletes one of your messages; resolves to an error to show, or null. */
  remove: (m: MessageView) => Promise<string | null>;
  /**
   * Adds your reaction with emoji to m, or takes it back if you already
   * reacted with it. Shown at once; sent now or when the connection is
   * back. Returns an error to show instead, or null.
   */
  react: (m: MessageView, emoji: string) => string | null;
};

/** A topic's messages, newest first, and sending to it. */
export function useChat(session: AppSession | null, space: string, topic: string): Chat {
  const [loaded, setLoaded] = useState<MessageView[] | null>(null);
  const [changes, setChanges] = useState<Map<string, Change>>(new Map());
  // Reactions (M7 T4, see reactions.ts): what you asked for, shown until the
  // backend agrees, and the writes still to send, in order.
  const [wanted, setWanted] = useState<Map<string, Wanted>>(new Map());
  const reactOps = useRef<ReactOp[]>([]);
  const reacting = useRef(false);
  const loadedRef = useRef(loaded);
  useEffect(() => {
    loadedRef.current = loaded;
  }, [loaded]);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // How the last request went: down (no connection), up (got through since
  // the socket went down), or unknown.
  const [net, setNet] = useState<'unknown' | 'up' | 'down'>('unknown');
  const [socketDown, setSocketDown] = useState(false); // for OFFLINE_AFTER_MS
  const offline = net === 'down' || (socketDown && net !== 'up');
  const offlineRef = useRef(offline);
  useEffect(() => {
    offlineRef.current = offline;
  }, [offline]);
  const [catchingUp, setCatchingUp] = useState(false);
  const inFlight = useRef(new Set<string>());
  const flushRef = useRef<() => Promise<void>>(async () => {}); // flush, below
  const older = useRef<{ cursor?: string; loading: boolean; done: boolean }>({ loading: false, done: false });
  const outgoingRef = useRef(outgoing);
  useEffect(() => {
    outgoingRef.current = outgoing;
  }, [outgoing]);

  // A request got through: the connection is back, whatever the socket says
  // (and it shouldn't wait out its backoff).
  const reachable = () => {
    setNet('up');
    live()?.nudge();
  };

  // Fetches the newest page and merges it in; confirms outgoing messages
  // that have arrived.
  const loadNewest = useCallback(async (): Promise<boolean> => {
    if (!session) return false;
    try {
      const page = await getMessages(session, { space, topic });
      setLoaded((prev) => merge(prev, page.messages, !page.cursor));
      if (!older.current.cursor && !older.current.done) {
        older.current.cursor = page.cursor;
        older.current.done = !page.cursor;
      }
      const arrived = new Set(page.messages.map((m) => m.uri));
      setOutgoing((out) => out.filter((o) => !arrived.has(o.uri)));
      setError(null);
      reachable();
      return true;
    } catch (e) {
      const network = !(e instanceof ApiError);
      setNet(network ? 'down' : 'up');
      // Without a connection the bar says so; no need to repeat it here.
      setError(network ? null : apiErrorMessage(e, 'load messages'));
      return false;
    }
  }, [session, space, topic]);

  useFocusEffect(
    useCallback(() => {
      let stop = false;
      let timer: ReturnType<typeof setTimeout>;
      const tick = async () => {
        if (await loadNewest()) flushRef.current();
        if (stop) return;
        const waiting = outgoingRef.current.some((o) => o.state === 'sent' || o.state === 'delayed');
        const up = live()?.status === 'connected';
        const wait = offlineRef.current
          ? POLL_OFFLINE_MS
          : up
            ? waiting
              ? POLL_LIVE_PENDING_MS
              : POLL_LIVE_IDLE_MS
            : waiting
              ? POLL_PENDING_MS
              : POLL_IDLE_MS;
        timer = setTimeout(tick, wait);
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
          setLoaded((prev) => prev?.filter((m) => m.uri !== ev.uri) ?? prev);
          return;
        }
        const m = ev.message;
        if (!m || m.topic !== topic) return;
        setLoaded((prev) => merge(prev, [m]));
        setOutgoing((out) => out.filter((o) => o.uri !== m.uri));
      });
      // "No connection" once the socket has been down a moment (it also
      // drops for a normal reconnect); "Catching up…" while the refetch after
      // it runs. Queued messages go out once it's back.
      let downTimer: ReturnType<typeof setTimeout> | undefined;
      const watchDown = (status: string) => {
        clearTimeout(downTimer);
        if (status === 'connected') setSocketDown(false);
        else
          downTimer = setTimeout(() => {
            setSocketDown(true);
            setNet((n) => (n === 'up' ? 'unknown' : n)); // that was before the drop
          }, OFFLINE_AFTER_MS);
      };
      watchDown(conn.status);
      const offStatus = conn.onStatus((status, resumed) => {
        watchDown(status);
        if (status !== 'connected') return;
        flushRef.current();
        if (!resumed) return;
        setCatchingUp(true);
        loadNewest().finally(() => setCatchingUp(false));
      });
      return () => {
        offEvents();
        offStatus();
        clearTimeout(downTimer);
      };
    }, [space, topic, loadNewest]),
  );

  // What you want shown over the backend's reactions drops away once it
  // agrees (and nothing for it is still to send).
  useEffect(() => {
    if (loaded && session) setWanted((w) => settle(w, loaded, session.did, reactOps.current));
  }, [loaded, session]);

  // Local changes apply while the backend still has the version they were
  // made on; once it reports anything newer (our edit, or a later one), its
  // copy wins. A deleted message just stops appearing.
  const edited =
    loaded &&
    (changes.size === 0
      ? loaded
      : loaded.flatMap((m): MessageView[] => {
          const c = changes.get(m.uri);
          if (!c || c.base !== version(m)) return [m];
          if (c.kind === 'delete') return [];
          return [{ ...m, text: c.text, editedAt: m.editedAt ?? (new Date().toISOString() as MessageView['editedAt']) }];
        }));
  const me = session?.did;
  const messages = edited && me && wanted.size > 0 ? edited.map((m) => withWanted(m, me, wanted)) : edited;

  // The backend's copy's version (m may be shown with a change over it).
  const base = (m: MessageView) => version(loaded?.find((x) => x.uri === m.uri) ?? m);

  const setChange = (uri: string, c: Change | null) =>
    setChanges((cs) => {
      const next = new Map(cs);
      if (c) next.set(uri, c);
      else next.delete(uri);
      return next;
    });

  const edit = async (m: MessageView, text: string): Promise<string | null> => {
    if (!session) return 'Sign in again to edit.';
    const trimmed = text.trim();
    // A photo message may lose its text; its photos stay.
    if (!trimmed && !m.images?.length) return 'A message can’t be empty. Delete it instead.';
    if (trimmed === m.text) return null;
    try {
      newMessage(trimmed, m.topic); // too long?
    } catch {
      return 'That message is too long.';
    }
    const before = changes.get(m.uri) ?? null;
    setChange(m.uri, { kind: 'edit', text: trimmed, base: base(m) });
    try {
      // The stored record with only its text changed: it keeps its images
      // and its place in the chat (createdAt).
      const record = await withNewText(session, space, m.uri, trimmed);
      await editMessage(session, space, m.uri, record);
      return null;
    } catch (e) {
      setChange(m.uri, before);
      return apiErrorMessage(e, 'edit the message');
    }
  };

  const remove = async (m: MessageView): Promise<string | null> => {
    if (!session) return 'Sign in again to delete.';
    const before = changes.get(m.uri) ?? null;
    setChange(m.uri, { kind: 'delete', base: base(m) });
    try {
      await deleteMessage(session, space, m.uri);
      return null;
    } catch (e) {
      setChange(m.uri, before);
      return apiErrorMessage(e, 'delete the message');
    }
  };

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

  // Sends o once (not if it's already on its way). Resolves to false if
  // there was no connection.
  const write = useCallback(
    async (o: Outgoing): Promise<boolean> => {
      if (!session || inFlight.current.has(o.id)) return true;
      inFlight.current.add(o.id);
      const tries = o.tries + 1;
      update(o.id, { state: 'sending', tries, error: undefined });
      try {
        // Uploads are by content, so a retry that uploads again gets the same blobs.
        let blobs = o.blobs;
        if (o.images.length > 0 && blobs?.length !== o.images.length) {
          blobs = [];
          for (const image of o.images) blobs.push(await uploadBlob(session, image));
          update(o.id, { blobs });
        }
        const images = o.images.map((image, i) => ({ blob: blobs![i], width: image.width, height: image.height }));
        // A retry sends the same record key and createdAt as the first try.
        await sendMessage(session, space, newMessage(o.text, topic, new Date(o.createdAt), images), o.rkey);
        update(o.id, { state: 'sent', sentAt: Date.now() });
        reachable();
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.error === 'RecordAlreadyExists') {
          // An earlier try got there (its answer was lost): it's sent.
          update(o.id, { state: 'sent', sentAt: Date.now() });
          reachable();
          return true;
        }
        if (e instanceof ApiError && e.status === 400 && o.blobs && /blob/i.test(`${e.error} ${e.message}`) && tries < MAX_TRIES) {
          // The PDS no longer has an upload (it drops ones no message used
          // for a while): upload again on the next try.
          update(o.id, { state: 'queued', blobs: undefined });
          return true;
        }
        const network = !(e instanceof ApiError);
        const serverDown = e instanceof ApiError && (e.status >= 500 || e.status === 429);
        if (network) setNet('down');
        if (network || (serverDown && tries < MAX_TRIES)) {
          update(o.id, { state: 'queued' });
          return !network;
        }
        update(o.id, { state: 'failed', error: apiErrorMessage(e, 'send') });
        return true;
      } finally {
        inFlight.current.delete(o.id);
      }
    },
    [session, space, topic],
  );

  // Sends queued reaction writes in order, until one finds no connection or
  // the server is having trouble (the next flush tries again). A write the
  // PDS refuses is dropped with the rest for its emoji, and what you wanted
  // for it is forgotten, so the backend's copy shows again.
  const flushReactions = useCallback(async () => {
    if (!session || reacting.current) return;
    reacting.current = true;
    try {
      while (reactOps.current.length > 0) {
        const op = { ...reactOps.current[0], started: true };
        // Marked before it's sent: a take-back from now on must delete it.
        reactOps.current = reactOps.current.map((o) => (o.id === op.id ? op : o));
        try {
          if (op.kind === 'create') await sendReaction(session, space, newReaction({ uri: op.uri, cid: op.cid }, op.emoji), op.rkey);
          else await deleteReaction(session, space, op.rkey);
        } catch (e) {
          const done =
            e instanceof ApiError &&
            ((op.kind === 'create' && e.error === 'RecordAlreadyExists') || (op.kind === 'delete' && e.error.includes('NotFound')));
          if (!done) {
            if (!(e instanceof ApiError)) {
              setNet('down');
              return;
            }
            if (e.status >= 500 || e.status === 429) return;
            const key = reactionKey(op.uri, op.emoji);
            reactOps.current = reactOps.current.filter((o) => reactionKey(o.uri, o.emoji) !== key);
            setWanted((w) => {
              const next = new Map(w);
              next.delete(key);
              return next;
            });
            setError(apiErrorMessage(e, 'react'));
            continue;
          }
        }
        reactOps.current = reactOps.current.filter((o) => o.id !== op.id);
        reachable();
      }
    } finally {
      reacting.current = false;
      setWanted((w) => settle(w, loadedRef.current ?? [], session.did, reactOps.current));
    }
  }, [session, space]);

  // Sends queued messages, oldest first, until one finds no connection;
  // then queued reactions.
  const flush = useCallback(async () => {
    for (const o of outgoingRef.current) {
      if (o.state === 'queued' && !(await write(o))) return;
    }
    await flushReactions();
  }, [write, flushReactions]);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  /** Sends text and images; returns an error to show instead if it can't be sent at all. */
  const send = (text: string, images: Attachment[] = []): string | null => {
    const trimmed = text.trim();
    if (!trimmed && images.length === 0) return null;
    if (images.length > MAX_IMAGES) return `You can send up to ${MAX_IMAGES} photos at once.`;
    try {
      newMessage(trimmed, topic); // validates (length) before it shows as sending
    } catch {
      return 'That message is too long.';
    }
    if (!session) return 'Sign in again to send.';
    const rkey = nextTid();
    const o: Outgoing = {
      id: rkey,
      text: trimmed,
      images,
      createdAt: new Date().toISOString(),
      // Known offline: wait for the connection rather than fail a request.
      state: offline ? 'queued' : 'sending',
      rkey,
      uri: messageUri(space, session.did, rkey),
      tries: 0,
    };
    setOutgoing((out) => [...out, o]);
    if (o.state === 'sending') write(o);
    return null;
  };

  /** Sends a failed or queued message now. */
  const retry = (id: string) => {
    const o = outgoingRef.current.find((x) => x.id === id);
    if (!o || (o.state !== 'failed' && o.state !== 'queued')) return;
    write({ ...o, tries: 0 });
  };

  const discard = (id: string): boolean => {
    const o = outgoingRef.current.find((x) => x.id === id);
    if (!o || (o.state !== 'failed' && o.state !== 'queued') || inFlight.current.has(id)) return false;
    outgoingRef.current = outgoingRef.current.filter((x) => x.id !== id);
    setOutgoing((out) => out.filter((x) => x.id !== id));
    return true;
  };

  const react = (m: MessageView, emoji: string): string | null => {
    if (!session) return 'Sign in again to react.';
    const backend = loaded?.find((x) => x.uri === m.uri) ?? m;
    if (!backend.cid) return 'This message can’t take reactions yet.';
    try {
      newReaction({ uri: backend.uri, cid: backend.cid }, emoji); // a single emoji?
    } catch {
      return 'Pick a single emoji.';
    }
    const plan = planToggle(m, backend, emoji, session.did, reactOps.current, nextTid());
    reactOps.current = plan.ops;
    setWanted((w) => new Map(w).set(reactionKey(plan.wanted.uri, plan.wanted.emoji), plan.wanted));
    if (!offline) flushReactions();
    return null;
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
      setLoaded((prev) => merge(prev, page.messages));
      o.cursor = page.cursor;
      o.done = !page.cursor;
    } catch (e) {
      setError(apiErrorMessage(e, 'load older messages'));
    } finally {
      o.loading = false;
    }
  };

  return { messages, outgoing, error, offline, catchingUp: catchingUp && !offline, refreshing, refresh, loadOlder, send, retry, discard, edit, remove, react };
}

// Merges a page into what's loaded (by URI, the page wins), newest first.
// For the newest page, anything loaded within its span that it lacks was
// deleted: from its oldest message on, or everything if it's the only page.
function merge(prev: MessageView[] | null, page: MessageView[], complete?: boolean): MessageView[] {
  let kept = prev ?? [];
  if (complete !== undefined) {
    const inPage = new Set(page.map((m) => m.uri));
    const oldest = page.length ? page[page.length - 1].sentAt : null;
    kept = kept.filter((m) => inPage.has(m.uri) || (!complete && (oldest === null || m.sentAt <= oldest)));
  }
  const byUri = new Map(kept.map((m) => [m.uri, m]));
  for (const m of page) byUri.set(m.uri, m);
  return [...byUri.values()].sort((a, b) =>
    a.sentAt === b.sentAt ? (a.uri < b.uri ? 1 : -1) : a.sentAt < b.sentAt ? 1 : -1,
  );
}

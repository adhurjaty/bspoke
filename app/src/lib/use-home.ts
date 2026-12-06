import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import { getHome, type FeedItem } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { apiErrorMessage } from '@/lib/errors';
import { live } from '@/lib/live';

// Live events only say something changed; the feed refetches its newest
// page, at most this often. Polling is the fallback while the socket is down.
const LIVE_REFETCH_MS = 1_000;
const POLL_MS = 15_000;

export type Home = {
  items: FeedItem[] | null;
  error: string | null;
  refreshing: boolean;
  refresh: () => Promise<void>;
  loadOlder: () => Promise<void>;
};

/** The home feed, newest first, kept current while the screen is focused. */
export function useHome(session: AppSession | null): Home {
  const [items, setItems] = useState<FeedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const older = useRef<{ cursor?: string; loading: boolean; done: boolean }>({ loading: false, done: false });

  // The newest page replaces everything back to its oldest entry (dropping
  // deletes and picking up edits); older pages already loaded stay.
  const loadNewest = useCallback(async () => {
    if (!session) return;
    try {
      const page = await getHome(session);
      const o = older.current;
      if (!o.cursor && !o.done) {
        o.cursor = page.cursor;
        o.done = !page.cursor;
      }
      setItems((prev) => {
        if (!prev || !page.cursor) return page.feed; // first load, or the whole feed fits
        const oldest = page.feed[page.feed.length - 1];
        const inPage = new Set(page.feed.map((it) => it.message.uri));
        return [...page.feed, ...prev.filter((it) => !inPage.has(it.message.uri) && atOrOlder(it, oldest))];
      });
      setError(null);
    } catch (e) {
      setError(apiErrorMessage(e, 'load your feed'));
    }
  }, [session]);

  useFocusEffect(
    useCallback(() => {
      let stop = false;
      let timer: ReturnType<typeof setTimeout>;
      const tick = async () => {
        await loadNewest();
        if (!stop) timer = setTimeout(tick, POLL_MS);
      };
      tick();
      return () => {
        stop = true;
        clearTimeout(timer);
      };
    }, [loadNewest]),
  );

  // Any change in any of your spaces: refetch the newest page (throttled).
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useFocusEffect(
    useCallback(() => {
      const conn = live();
      if (!conn) return;
      const soon = () => {
        if (pending.current) return;
        pending.current = setTimeout(() => {
          pending.current = null;
          loadNewest();
        }, LIVE_REFETCH_MS);
      };
      const offEvents = conn.subscribe(soon);
      const offStatus = conn.onStatus((status, resumed) => {
        if (status === 'connected' && resumed) soon();
      });
      return () => {
        offEvents();
        offStatus();
        if (pending.current) clearTimeout(pending.current);
        pending.current = null;
      };
    }, [loadNewest]),
  );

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
      const page = await getHome(session, { cursor: o.cursor });
      setItems((prev) => {
        const seen = new Set((prev ?? []).map((it) => it.message.uri));
        return [...(prev ?? []), ...page.feed.filter((it) => !seen.has(it.message.uri))];
      });
      o.cursor = page.cursor;
      o.done = !page.cursor;
    } catch (e) {
      setError(apiErrorMessage(e, 'load older messages'));
    } finally {
      o.loading = false;
    }
  };

  return { items, error, refreshing, refresh, loadOlder };
}

// Whether a sorts at or below b in the feed (newest first).
function atOrOlder(a: FeedItem, b: FeedItem): boolean {
  const x = a.message, y = b.message;
  return x.sentAt === y.sentAt ? x.uri <= y.uri : x.sentAt < y.sentAt;
}

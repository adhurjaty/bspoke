import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { getProfile, putProfile } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';

// Your alias, by account, shared by the header and Settings so a change
// shows in both at once. undefined: not loaded yet; '' none.
const aliases = new Map<string, string>();
const listeners = new Set<() => void>();
const loading = new Map<string, Promise<void>>();

function load(session: AppSession): Promise<void> {
  let p = loading.get(session.did);
  if (!p) {
    p = getProfile(session)
      .then((r) => {
        aliases.set(session.did, r.displayName ?? '');
        listeners.forEach((fn) => fn());
      })
      .catch(() => {}) // shown as the handle until it loads
      .finally(() => loading.delete(session.did));
    loading.set(session.did, p);
  }
  return p;
}

/** Your alias: undefined while loading, '' if you have none. */
export function useMyAlias(session: AppSession | null): string | undefined {
  const did = session?.did;
  useEffect(() => {
    if (session && !aliases.has(session.did)) load(session);
  }, [session]);
  const get = useCallback(() => (did ? aliases.get(did) : undefined), [did]);
  return useSyncExternalStore(subscribe, get);
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Saves your alias ('' clears it) and returns it as the API stored it. */
export async function saveMyAlias(session: AppSession, displayName: string): Promise<string> {
  const r = await putProfile(session, displayName);
  const saved = r.displayName ?? '';
  aliases.set(session.did, saved);
  listeners.forEach((fn) => fn());
  return saved;
}

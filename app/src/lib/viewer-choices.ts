// Which viewer each channel shows, per account (M11 T9, D1): kept on this
// device so a channel opens at once, and synced through the backend so the
// choice follows the account to its other devices. The rules are in
// src/viewer-host/choices.ts.

import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { createMMKV } from 'react-native-mmkv';

import { getViewerChoices, putViewerChoice } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { choose as chooseIn, chosenViewer, merge, type Synced } from '@/viewer-host/choices';
import { BUILT_IN_VIEWERS } from '@/viewers/generated/viewers';

const store = createMMKV({ id: 'bspoke.viewer-choices' });
const KNOWN = BUILT_IN_VIEWERS.map((v) => v.id);

function load(did: string): Synced {
  try {
    const s = JSON.parse(store.getString(did) ?? '') as Synced;
    if (s && typeof s.choices === 'object' && typeof s.pending === 'object') return s;
  } catch {}
  return { choices: {}, pending: {} };
}

const save = (did: string, s: Synced) => store.set(did, JSON.stringify(s));

/** One sync at a time per account; a second asks for another pass. */
const syncing = new Map<string, { again: boolean }>();

/** Sends this device's unsent changes, then takes the backend's list. */
export async function syncViewerChoices(session: AppSession): Promise<void> {
  const did = session.did;
  const running = syncing.get(did);
  if (running) {
    running.again = true;
    return;
  }
  const run = { again: true };
  syncing.set(did, run);
  try {
    while (run.again) {
      run.again = false;
      for (const [key, viewer] of Object.entries(load(did).pending)) {
        const at = key.lastIndexOf('#');
        await putViewerChoice(session, { space: key.slice(0, at), topic: key.slice(at + 1), ...(viewer ? { viewer } : {}) });
        // Only if it wasn't changed again meanwhile.
        const now = load(did);
        if (now.pending[key] === viewer) {
          delete now.pending[key];
          save(did, now);
        }
      }
      const { choices } = await getViewerChoices(session);
      const now = load(did);
      save(did, { choices: merge(choices, now.pending), pending: now.pending });
    }
  } finally {
    syncing.delete(did);
  }
}

/**
 * A channel's viewer ID. It's read when the channel opens and changes only
 * when it's switched here; a switch on another device shows on the next
 * open, after this one's sync.
 */
export function useViewerChoice(session: AppSession | null, space: string, topic: string): [string, (id: string) => void] {
  const did = session?.did;
  const key = `${did}|${space}|${topic}`;
  // Read once per channel (and account); a later sync doesn't swap it mid-view.
  const opened = useMemo(() => (did ? chosenViewer(load(did).choices, space, topic, KNOWN) : 'default'), [did, space, topic]);
  const [switched, setSwitched] = useState<{ key: string; id: string } | null>(null);
  const viewer = switched?.key === key ? switched.id : opened;
  useEffect(() => {
    if (session) syncViewerChoices(session).catch(() => {}); // kept as unsent; tried again on the next open
  }, [session]);
  const choose = (id: string) => {
    if (!session) return;
    save(session.did, chooseIn(load(session.did), space, topic, id));
    setSwitched({ key, id });
    syncViewerChoices(session).catch(() => {});
  };
  return [viewer, choose];
}


/**
 * Syncs when the app starts and each time it comes back to the foreground,
 * so a choice made on another device is here by the channel's next open.
 */
export function useViewerChoiceSync(session: AppSession | null): void {
  useEffect(() => {
    if (!session) return;
    const sync = () => syncViewerChoices(session).catch(() => {});
    sync();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') sync();
    });
    return () => sub.remove();
  }, [session]);
}

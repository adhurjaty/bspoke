import { useSyncExternalStore } from 'react';
import { createMMKV } from 'react-native-mmkv';

// The invite code being redeemed. Kept on the device, not in screen state,
// so it survives the sign-in round trips (browser, Google sheet) and the app
// being killed in between. Cleared once the person joins or declines.
const store = createMMKV({ id: 'bspoke.invite' });
const KEY = 'pendingInvite';
const listeners = new Set<() => void>();

// Invite links: https://bspoke.social/i/<code> (App Links, and what people
// share) and social.bspoke://invite/<code> (the web page's button).
const LINK = /(?:^|\/)(?:i|invite)\/([A-Za-z0-9_-]{22})(?=$|[/?#])/;

/** The invite code in a link the app was opened with, if it's an invite link. */
export function inviteCodeFromLink(link: string): string | null {
  return LINK.exec(link)?.[1] ?? null;
}

export function setPendingInvite(code: string | null): void {
  if (code) store.set(KEY, code);
  else store.remove(KEY);
  listeners.forEach((fn) => fn());
}

export function getPendingInvite(): string | null {
  return store.getString(KEY) ?? null;
}

/** The pending invite code, re-rendering when it changes. */
export function usePendingInvite(): string | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getPendingInvite,
  );
}

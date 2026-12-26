import * as Linking from 'expo-linking';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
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

/**
 * Android: when the system has killed the app and a link restarts it in its
 * old task, the activity is rebuilt from the task's first intent, so the
 * router's launch URL is that stale one and the link itself is lost before
 * JavaScript listens. expo-linking records it anyway; an invite found there
 * becomes the pending invite, as +native-intent does for other launches.
 */
export function captureLaunchInvite(): void {
  if (Platform.OS !== 'android') return;
  const url = Linking.getLinkingURL();
  const code = url ? inviteCodeFromLink(url) : null;
  if (code && code !== getPendingInvite()) setPendingInvite(code);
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

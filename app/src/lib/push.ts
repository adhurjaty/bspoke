import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { createMMKV } from 'react-native-mmkv';

import { registerPush, unregisterPush } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { isOpenerMounted, openTarget, setPendingTarget } from '@/lib/open-target';

// A push that arrives while the app is open still shows as a banner; the
// backend skips people with the app in the foreground (M4-D3), so this is
// rare.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export const MESSAGES_CHANNEL = 'messages';

// Per device, not per account: "off" means the person turned pushes off on
// this phone; "asked" means the app has asked for permission once already.
const store = createMMKV({ id: 'bspoke.push' });
const OFF = 'off';
const ASKED = 'asked';
const TOKEN = 'token'; // the token last registered, to unregister on sign-out

export type PushState = 'on' | 'off' | 'denied' | 'unavailable';

// No emulator check: Android emulators with Google Play get FCM tokens;
// where push really isn't available, getExpoPushTokenAsync says so.
type TokenResult = { token: string } | { error: 'denied' | 'unavailable' };

async function ensureChannel() {
  if (Platform.OS === 'android') {
    // Android won't ask for permission until a channel exists.
    await Notifications.setNotificationChannelAsync(MESSAGES_CHANNEL, {
      name: 'Messages',
      importance: AndroidImportance.HIGH,
    });
  }
}

/** This device's push token, asking for permission first if ask is set. */
async function getToken(ask: boolean): Promise<TokenResult> {
  await ensureChannel();
  let { status, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status !== 'granted' && ask && canAskAgain) {
    store.set(ASKED, true);
    ({ status } = await Notifications.requestPermissionsAsync());
  }
  if (status !== 'granted') return { error: 'denied' };
  const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
  try {
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    return { token: data };
  } catch (e) {
    if (__DEV__) console.warn('push token failed:', e);
    return { error: 'unavailable' };
  }
}

async function register(session: AppSession, token: string) {
  await registerPush(session, token, Platform.OS === 'ios' ? 'ios' : 'android');
  store.set(TOKEN, token);
}

/**
 * On every signed-in launch: registers this device again if pushes are on
 * and permitted (tokens die with an uninstall and can rotate; see S1 in
 * docs/M4.md). Never asks for permission.
 */
export async function syncPush(session: AppSession): Promise<void> {
  if (store.getBoolean(OFF)) return;
  const r = await getToken(false);
  if ('token' in r) await register(session, r.token);
}

/**
 * Asks once, at a moment the reason is obvious (after creating or joining
 * a group), unless the person turned pushes off or was asked before.
 */
export async function offerPush(session: AppSession): Promise<void> {
  if (store.getBoolean(OFF) || store.getBoolean(ASKED)) return;
  const r = await getToken(true);
  if ('token' in r) await register(session, r.token);
}

/** The account panel's toggle: on asks if needed. */
export async function setPushEnabled(session: AppSession, on: boolean): Promise<PushState> {
  if (!on) {
    store.set(OFF, true);
    await unregisterCurrent(session);
    return 'off';
  }
  store.remove(OFF);
  const r = await getToken(true);
  if ('error' in r) return r.error;
  await register(session, r.token);
  return 'on';
}

/** Stops pushes to this device for session's account (sign-out). */
export async function unregisterCurrent(session: AppSession): Promise<void> {
  const token = store.getString(TOKEN);
  if (!token) return;
  try {
    await unregisterPush(session, token);
    store.remove(TOKEN);
  } catch (e) {
    // Left registered, a signed-out phone would keep showing this account's
    // messages. Deleting the device token instead makes Expo report it as
    // DeviceNotRegistered, so the backend drops it on the next push; the
    // next sign-in gets a fresh one.
    if (__DEV__) console.warn('unregisterPush failed:', e);
    await Notifications.unregisterForNotificationsAsync().catch(() => {});
    store.remove(TOKEN);
  }
}

/** What the account panel shows for this device. */
export function usePushState(): [PushState | null, (s: PushState) => void] {
  const [state, setState] = useState<PushState | null>(() => (store.getBoolean(OFF) ? 'off' : null));
  useEffect(() => {
    if (store.getBoolean(OFF)) return;
    // Android 13+ says "denied" before it has ever asked; only a refusal it
    // won't ask about again has to be undone in system settings.
    Notifications.getPermissionsAsync().then(({ status, canAskAgain }) =>
      setState(status === 'granted' ? 'on' : canAskAgain ? 'off' : 'denied'),
    );
  }, []);
  return [state, setState];
}

/** Keeps the backend's copy of this device's token current while signed in. */
export function usePushRegistration(session: AppSession | null) {
  useEffect(() => {
    if (!session) return;
    syncPush(session).catch((e) => __DEV__ && console.warn('syncPush failed:', e));
    // Android fires this on every native token fetch, including the one
    // inside getExpoPushTokenAsync, so it must not fetch again (that loops):
    // it converts the token it was given and registers only a changed one.
    const sub = Notifications.addPushTokenListener((devicePushToken) => {
      if (store.getBoolean(OFF)) return;
      const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
      Notifications.getExpoPushTokenAsync({ projectId, devicePushToken })
        .then(({ data }) => (data !== store.getString(TOKEN) ? register(session, data) : undefined))
        .catch((e) => __DEV__ && console.warn('push token update failed:', e));
    });
    return () => sub.remove();
  }, [session]);
}

// The last tap handled. Module-wide: the last response outlives the hook,
// which remounts on signing out and in, and would replay it.
let handledTap: string | null = null;

/**
 * Tapping a push opens its chat inside its group, including from a cold
 * start; a report push (moderators only) opens the group's settings at
 * Reports. On a cold start the opener does it (see lib/open-target.ts).
 */
export function useNotificationTaps(session: AppSession | null) {
  const last = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (!session || !last || last.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = last.notification.request.identifier;
    if (handledTap === id) return;
    handledTap = id;
    const data = last.notification.request.content.data as { space?: string; topic?: string; kind?: string; uri?: string };
    if (typeof data?.space !== 'string') return;
    const target = { space: data.space, topic: data.topic, kind: data.kind, uri: typeof data.uri === 'string' ? data.uri : undefined };
    if (isOpenerMounted()) setPendingTarget(target);
    else openTarget(session, target).catch(() => {}); // stay where they are
  }, [last, session]);
}

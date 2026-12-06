import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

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

// No emulator check: Android emulators with Google Play get FCM tokens; where
// push really isn't available, getExpoPushTokenAsync says so.
export type PushResult = { token: string } | { error: 'denied' | string };

/**
 * Asks for permission if needed and returns this device's Expo push token.
 * Android needs the channel to exist before it will ask.
 */
export async function getPushToken(): Promise<PushResult> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(MESSAGES_CHANNEL, {
      name: 'Messages',
      importance: AndroidImportance.HIGH,
    });
  }
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') ({ status } = await Notifications.requestPermissionsAsync());
  if (status !== 'granted') return { error: 'denied' };
  const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
  try {
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    return { token: data };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Tapping a message push opens its chat, including from a cold start. */
export function useNotificationTaps() {
  const last = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!last || last.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = last.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    const data = last.notification.request.content.data as { space?: string; topic?: string };
    if (typeof data?.space !== 'string') return;
    router.push({ pathname: '/groups/chat', params: { space: data.space, topic: data.topic ?? 'general', from: 'home' } });
  }, [last]);
}

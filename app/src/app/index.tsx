import { Redirect, Stack } from 'expo-router';
import { useEffect, useLayoutEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';

import { YouButton } from '@/components/header-buttons';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { getGroups, type Group } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { lastGroup } from '@/lib/last-group';
import {
  onPendingTarget,
  openTarget,
  peekPendingTarget,
  setOpenerMounted,
  takePendingTarget,
  type PushTarget,
} from '@/lib/open-target';
import { pickGroup } from '@/lib/pick-group';
import { useSession } from '@/lib/session';

/**
 * Where the app opens: the group last looked at, else the first one. With
 * none (new, or the last one left), the no-groups screen in the drawer.
 * A push tapped to start the app opens its group and chat instead.
 */
export default function Opener() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [target, setTarget] = useState<PushTarget | null>(peekPendingTarget);

  // Tells the push tap handler to leave a cold start's tap to the opener.
  useLayoutEffect(() => {
    setOpenerMounted(true);
    const off = onPendingTarget(() => setTarget(peekPendingTarget()));
    return () => {
      off();
      setOpenerMounted(false);
    };
  }, []);

  useEffect(() => {
    if (!session || !target) return;
    takePendingTarget();
    openTarget(session, target, true).then(
      (opened) => !opened && setTarget(null), // not one of theirs: open as usual
      () => setTarget(null),
    );
  }, [session, target]);

  useEffect(() => {
    if (!session) return;
    let live = true;
    getGroups(session).then(
      (r) => live && setGroups(r.groups),
      (e) => live && setError(apiErrorMessage(e, 'load your groups')),
    );
    return () => {
      live = false;
    };
  }, [session, attempt]);

  if (session && groups && !target) {
    const g = pickGroup(groups, lastGroup(session.did));
    if (g) return <Redirect href={{ pathname: '/g/[space]', params: { space: g.space } }} />;
    return <Redirect href="/welcome" />;
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: '', headerRight: () => <YouButton /> }} />
      {error ? (
        <>
          <ThemedText>{error}</ThemedText>
          <Pressable
            onPress={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
            accessibilityRole="button"
            style={styles.retry}>
            <ThemedText type="smallBold">Try again</ThemedText>
          </Pressable>
        </>
      ) : (
        <ActivityIndicator />
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.three, padding: Spacing.four },
  retry: { padding: Spacing.two },
});

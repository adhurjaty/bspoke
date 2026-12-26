import { Redirect, Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';

import { YouButton } from '@/components/header-buttons';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { getGroups, type Group } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { lastGroup } from '@/lib/last-group';
import { pickGroup } from '@/lib/pick-group';
import { useSession } from '@/lib/session';

/**
 * Where the app opens: the group last looked at, else the first one. With
 * none (new, or the last one left), says how to join (T8 finishes it).
 */
export default function Opener() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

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

  if (session && groups) {
    const g = pickGroup(groups, lastGroup(session.did));
    if (g) return <Redirect href={{ pathname: '/g/[space]', params: { space: g.space } }} />;
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: groups ? 'bspoke' : '', headerRight: () => <YouButton /> }} />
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
      ) : !groups ? (
        <ActivityIndicator />
      ) : (
        <>
          <ThemedText type="subtitle">No groups yet</ThemedText>
          <ThemedText themeColor="textSecondary" style={styles.center}>
            bspoke groups are invite-only. Ask someone in a group for its invite link, then open it on this phone.
          </ThemedText>
        </>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.three, padding: Spacing.four },
  center: { textAlign: 'center' },
  retry: { padding: Spacing.two },
});

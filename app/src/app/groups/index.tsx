import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { HeaderMaxFontScale, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getGroups, type Group } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';

const newGroup = () => router.push('/groups/new');

export default function GroupsScreen() {
  const { state } = useSession();
  const theme = useTheme();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const session = state.status === 'signedIn' ? state.session : null;

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const { groups } = await getGroups(session);
      setGroups(groups);
      setError(null);
    } catch (e) {
      setError(apiErrorMessage(e, 'load your groups'));
    }
  }, [session]);

  // Reload whenever the tab comes into view, e.g. after creating a group.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable
              onPress={newGroup}
              accessibilityRole="button"
              accessibilityLabel="New group"
              hitSlop={Spacing.three}>
              <ThemedText type="smallBold" maxFontSizeMultiplier={HeaderMaxFontScale}>
                New
              </ThemedText>
            </Pressable>
          ),
        }}
      />
      {groups === null && !error ? (
        <ActivityIndicator style={styles.center} />
      ) : (
        <FlatList
          data={groups ?? []}
          keyExtractor={(g) => g.space}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
          ListHeaderComponent={error ? <ThemedText type="small">{error}</ThemedText> : undefined}
          ListEmptyComponent={
            error ? undefined : (
              <View style={styles.empty}>
                <ThemedText themeColor="textSecondary">No groups yet.</ThemedText>
                <Pressable
                  onPress={newGroup}
                  accessibilityRole="button"
                  style={[styles.button, { backgroundColor: theme.text }]}>
                  <ThemedText type="smallBold" style={{ color: theme.background }}>
                    Create a group
                  </ThemedText>
                </Pressable>
              </View>
            )
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/groups/[space]', params: { space: item.space } })}
              accessibilityRole="button"
              style={({ pressed }) => [styles.row, { backgroundColor: theme.backgroundElement, opacity: pressed ? 0.7 : 1 }]}>
              <ThemedText type="smallBold">{item.name}</ThemedText>
              {item.description ? (
                <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                  {item.description}
                </ThemedText>
              ) : null}
              {session && item.owner === session.did ? (
                <ThemedText type="small" themeColor="textSecondary">
                  You own this group
                </ThemedText>
              ) : null}
            </Pressable>
          )}
        />
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1 },
  list: { padding: Spacing.three, gap: Spacing.two, flexGrow: 1 },
  row: { borderRadius: Spacing.three, padding: Spacing.three, gap: Spacing.one },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.three },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, paddingHorizontal: Spacing.four },
});

import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getBlocks, unblockAccount, type BlockView } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';

/** The people you've blocked, from your settings; unblock from here. */
export default function Blocked() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const theme = useTheme();
  const [blocks, setBlocks] = useState<BlockView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      setBlocks((await getBlocks(session)).blocks);
      setError(null);
    } catch (e) {
      setError(apiErrorMessage(e, 'load the people you’ve blocked'));
    }
  }, [session]);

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

  const unblock = (b: BlockView) =>
    Alert.alert(`Unblock ${who(b)}?`, 'You’ll see their messages again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Unblock',
        onPress: async () => {
          try {
            await unblockAccount(session!, b.subject.did);
            setBlocks((bs) => bs?.filter((x) => x.subject.did !== b.subject.did) ?? null);
          } catch (e) {
            Alert.alert('Couldn’t unblock', apiErrorMessage(e, 'unblock'));
          }
        },
      },
    ]);

  return (
    <ThemedView style={styles.container}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        {error && <ThemedText type="small">{error}</ThemedText>}
        {blocks === null && !error && <ActivityIndicator />}
        {blocks?.length === 0 && (
          <ThemedText type="small" themeColor="textSecondary" style={styles.empty}>
            No one. When you block someone from a message, you stop seeing their messages, and they show up here.
          </ThemedText>
        )}
        {blocks && blocks.length > 0 && (
          <View style={[styles.card, { backgroundColor: theme.backgroundElement }]}>
            {blocks.map((b, i) => (
              <View
                key={b.subject.did}
                style={[styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.backgroundSelected }]}>
                <Avatar id={b.subject.did} name={b.subject.handle ?? b.subject.did} size="person" kind="person" />
                <ThemedText type="small" numberOfLines={1} style={styles.grow}>
                  {who(b)}
                </ThemedText>
                <Pressable
                  onPress={() => unblock(b)}
                  accessibilityRole="button"
                  accessibilityLabel={`Unblock ${who(b)}`}
                  hitSlop={Spacing.two}
                  style={styles.action}>
                  <ThemedText type="small" style={{ color: theme.accent }}>
                    Unblock
                  </ThemedText>
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </ThemedView>
  );
}

function who(b: BlockView): string {
  return b.subject.handle ? `@${b.subject.handle}` : b.subject.did;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: Spacing.three, gap: Spacing.three, width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center' },
  empty: { textAlign: 'center', padding: Spacing.three },
  card: { borderRadius: 14, paddingHorizontal: Spacing.three, paddingVertical: Spacing.one },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 52 },
  grow: { flex: 1 },
  action: { minHeight: 44, justifyContent: 'center' },
});

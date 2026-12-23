import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Account } from '@/components/account';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { findGroup, getGroups, type FeedItem, type Group } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useHome } from '@/lib/use-home';

/**
 * Home: every message from your groups and subgroups, newest first. Tap one
 * to open its chat. The account panel (handle, sign out) folds out of the header.
 */
export default function HomeScreen() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const theme = useTheme();
  const home = useHome(session);
  const [showAccount, setShowAccount] = useState(false);
  // Feed items carry the topic's slug; its display name comes from getGroups.
  const [groups, setGroups] = useState<Group[]>([]);
  useFocusEffect(
    useCallback(() => {
      if (!session) return;
      let current = true;
      getGroups(session)
        .then((r) => current && setGroups(r.groups))
        .catch(() => {}); // the slug will do
      return () => {
        current = false;
      };
    }, [session]),
  );
  const topicName = (space: string, slug: string) =>
    findGroup(groups, space)?.topics?.find((t) => t.slug === slug)?.name ?? slug;

  const open = (it: FeedItem) =>
    router.push({
      pathname: '/groups/chat',
      params: {
        space: it.group.space,
        topic: it.message.topic,
        topicName: topicName(it.group.space, it.message.topic),
        name: it.group.name,
        from: 'home',
      },
    });

  const renderItem = ({ item }: { item: FeedItem }) => {
    const m = item.message;
    const mine = m.author.did === session?.did;
    const who = mine ? 'You' : m.author.handle ? `@${m.author.handle}` : m.author.did;
    const where = item.group.parent ? `${item.group.parent.name} › ${item.group.name}` : item.group.name;
    const topic = topicName(item.group.space, m.topic);
    return (
      <Pressable
        onPress={() => open(item)}
        accessibilityRole="button"
        accessibilityLabel={`${who} in ${where}, #${topic}: ${m.text}`}
        style={[styles.item, { backgroundColor: theme.backgroundElement }]}>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {where} · #{topic}
        </ThemedText>
        <ThemedText type="smallBold" numberOfLines={1}>
          {who}
          <ThemedText type="small" themeColor="textSecondary">
            {' '}· {time(m.sentAt)}
            {m.editedAt ? ' · edited' : ''}
          </ThemedText>
        </ThemedText>
        <ThemedText numberOfLines={4}>{m.text}</ThemedText>
      </Pressable>
    );
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <View style={styles.header}>
          <ThemedText type="subtitle">Home</ThemedText>
          <Pressable onPress={() => setShowAccount((v) => !v)} accessibilityRole="button" hitSlop={Spacing.two}>
            <ThemedText type="small" themeColor="textSecondary">
              {showAccount ? 'Done' : 'Account'}
            </ThemedText>
          </Pressable>
        </View>
        {/* The account panel and any error scroll with the feed, so all of the
            panel can be reached at large text sizes. */}
        <FlatList
          data={home.items ?? []}
          keyExtractor={(it) => it.message.uri}
          renderItem={renderItem}
          contentContainerStyle={styles.list}
          onEndReached={home.loadOlder}
          onEndReachedThreshold={0.5}
          refreshControl={<RefreshControl refreshing={home.refreshing} onRefresh={home.refresh} />}
          ListHeaderComponent={
            <>
              {showAccount && session && (
                <ThemedView type="backgroundElement" style={styles.account}>
                  <Account session={session} />
                </ThemedView>
              )}
              {home.error && <ThemedText type="small">{home.error}</ThemedText>}
            </>
          }
          ListHeaderComponentStyle={styles.listHeader}
          ListEmptyComponent={
            home.items === null && !home.error ? (
              <ActivityIndicator style={styles.empty} />
            ) : (
              <ThemedText type="small" themeColor="textSecondary" style={styles.empty}>
                Messages from all your groups and subgroups show up here, newest first. New here? Start a group in Groups, or open an invite link.
              </ThemedText>
            )
          }
        />
      </SafeAreaView>
    </ThemedView>
  );
}

function time(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', justifyContent: 'center' },
  safeArea: { flex: 1, maxWidth: MaxContentWidth },
  // Wraps, so Account stays on screen under a large-text "Home".
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: Spacing.three,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  account: { borderRadius: Spacing.three, padding: Spacing.three, gap: Spacing.two },
  listHeader: { gap: Spacing.two },
  list: { padding: Spacing.three, gap: Spacing.two, paddingBottom: BottomTabInset + Spacing.three },
  item: { borderRadius: Spacing.three, padding: Spacing.three, gap: Spacing.half },
  empty: { textAlign: 'center', padding: Spacing.four },
});

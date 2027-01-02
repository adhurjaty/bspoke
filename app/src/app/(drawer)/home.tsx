import { router, useFocusEffect, useNavigation } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { DrawerButton, GroupTitle, HomeTile } from '@/components/header-buttons';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { findGroup, getGroups, type FeedItem, type Group } from '@/lib/api';
import { imagesSummary } from '@/lib/image-format';
import { personName } from '@/lib/names';
import { useSession } from '@/lib/session';
import { feedTime } from '@/lib/time';
import { useHome } from '@/lib/use-home';

/**
 * Home: every message from your groups and subgroups, newest first. Tap one
 * to open its chat. In the drawer, with a house where a group has its square,
 * as in the mockups.
 */
export default function HomeScreen() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const theme = useTheme();
  const home = useHome(session);
  const navigation = useNavigation();
  useEffect(() => {
    navigation.setOptions({
      headerTitle: () => <GroupTitle name="Home" subtitle="Latest from all your groups" />,
      headerLeft: () => (
        <DrawerButton label="Home">
          <HomeTile />
        </DrawerButton>
      ),
    });
  }, [navigation]);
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
      pathname: '/chat',
      params: {
        space: it.group.space,
        topic: it.message.topic,
        topicName: topicName(it.group.space, it.message.topic),
        name: it.group.name,
        from: 'home',
        focus: it.message.uri, // opens at the message (the web viewers)
      },
    });

  const renderItem = ({ item }: { item: FeedItem }) => {
    const m = item.message;
    const mine = m.author.did === session?.did;
    const who = mine ? 'You' : personName(m.author);
    const where = item.group.parent ? `${item.group.parent.name} › ${item.group.name}` : item.group.name;
    const topic = topicName(item.group.space, m.topic);
    return (
      <Pressable
        onPress={() => open(item)}
        accessibilityRole="button"
        accessibilityLabel={`${who} in ${where}, #${topic}: ${m.text || imagesSummary(m.images)}`}
        style={[styles.item, { backgroundColor: theme.backgroundElement }]}>
        <View style={styles.where}>
          {/* The top-level group's square: a subgroup shows its group's. */}
          <Avatar
            id={item.group.parent?.space ?? item.group.space}
            name={item.group.parent?.name ?? item.group.name}
            size="tiny"
            kind="group"
            icon={findGroup(groups, item.group.parent?.space ?? item.group.space)?.icon}
          />
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.grow}>
            {where} · #{topic}
          </ThemedText>
        </View>
        <ThemedText type="smallBold" numberOfLines={1}>
          {who}
          <ThemedText type="small" themeColor="textSecondary">
            {' '}· {feedTime(m.sentAt)}
            {m.editedAt ? ' · edited' : ''}
          </ThemedText>
        </ThemedText>
        {m.text ? (
          <ThemedText numberOfLines={4}>{m.text}</ThemedText>
        ) : (
          // A message with only images says what it holds (M8 T7).
          <ThemedText themeColor="textSecondary">{imagesSummary(m.images)}</ThemedText>
        )}
      </Pressable>
    );
  };

  return (
    <ThemedView style={styles.container}>
      <View style={styles.safeArea}>
        <FlatList
          data={home.items ?? []}
          keyExtractor={(it) => it.message.uri}
          renderItem={renderItem}
          contentContainerStyle={styles.list}
          onEndReached={home.loadOlder}
          onEndReachedThreshold={0.5}
          refreshControl={<RefreshControl refreshing={home.refreshing} onRefresh={home.refresh} />}
          ListHeaderComponent={home.error ? <ThemedText type="small">{home.error}</ThemedText> : undefined}
          ListHeaderComponentStyle={styles.listHeader}
          ListEmptyComponent={
            home.items === null && !home.error ? (
              <ActivityIndicator style={styles.empty} />
            ) : (
              <ThemedText type="small" themeColor="textSecondary" style={styles.empty}>
                Messages from all your groups and subgroups show up here, newest first.
              </ThemedText>
            )
          }
        />
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', justifyContent: 'center' },
  safeArea: { flex: 1, maxWidth: MaxContentWidth },
  listHeader: { gap: Spacing.two },
  list: { padding: Spacing.three, gap: Spacing.two + Spacing.half, paddingBottom: Spacing.five },
  item: { borderRadius: 14, paddingVertical: Spacing.two + Spacing.one, paddingHorizontal: Spacing.three - Spacing.half, gap: Spacing.one },
  where: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  grow: { flex: 1 },
  empty: { textAlign: 'center', padding: Spacing.four },
});

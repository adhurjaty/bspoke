import { router, useFocusEffect, useNavigation } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { DrawerButton, GroupTitle } from '@/components/header-buttons';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { findGroup, getGroups, type Group } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { setLastGroup } from '@/lib/last-group';
import { openGroup } from '@/lib/nav';
import { useSession } from '@/lib/session';

/**
 * A group or subgroup, as in the mockups: its topics, its subgroups (for a
 * top-level group), each with a "+", and Group settings at the bottom. A
 * non-secret subgroup the viewer isn't in shows only that.
 *
 * A top-level group is the drawer's main screen: it's remembered as the
 * group to open next time, and if it's gone (left or removed), the app
 * goes back to the opener, which picks another.
 */
export function GroupScreen({ space }: { space: string }) {
  const { state } = useSession();
  const navigation = useNavigation();
  const theme = useTheme();
  const session = state.status === 'signedIn' ? state.session : null;
  const [group, setGroup] = useState<Group | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const isSubgroup = !!group?.parent;
  const outsider = group?.viewerIsMember === false;

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const { groups } = await getGroups(session);
      const g = findGroup(groups, space);
      setGroup(g);
      if (!g) {
        if (!isSubgroupSpace(space)) {
          router.replace('/');
          return;
        }
        setError('This group isn’t available to you.');
        return;
      }
      if (!g.parent) setLastGroup(session.did, space);
      setError(null);
    } catch (e) {
      setError(apiErrorMessage(e, 'load the group'));
    }
  }, [session, space]);

  // On focus, so a topic or subgroup just added (or a rename) shows at once.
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

  // The header: a top-level group's square opens the drawer (a subgroup
  // keeps its back button); the name with the member count beside it.
  const name = group?.name ?? '';
  const count = group?.memberCount;
  const topLevel = !!group && !group.parent;
  useEffect(() => {
    navigation.setOptions({
      headerTitle: () => <GroupTitle name={name} count={count} />,
      ...(topLevel && {
        headerLeft: () => (
          <DrawerButton label={name}>
            <Avatar id={space} name={name} size="header" kind="group" />
          </DrawerButton>
        ),
      }),
    });
  }, [navigation, name, count, topLevel, space]);

  if (!group && !error) {
    return (
      <ThemedView style={styles.container}>
        <ActivityIndicator style={styles.container} />
      </ThemedView>
    );
  }

  const row = ({ pressed }: { pressed: boolean }) => [styles.row, pressed && { backgroundColor: theme.backgroundElement }];

  return (
    <ThemedView style={styles.container}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        {error && (
          <ThemedText type="small" style={styles.note}>
            {error}
          </ThemedText>
        )}
        {outsider && (
          <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
            You’re not in this subgroup. Ask someone in it to add you.
          </ThemedText>
        )}

        {group && !outsider && (
          <View style={styles.section}>
            <SectionHeader
              title="Topics"
              add="Add topic"
              onAdd={() => router.push({ pathname: '/add-topic', params: { space, groupName: group.name } })}
            />
            {(group.topics ?? [{ slug: 'general', name: 'general', pinned: true }]).map((t) => (
              <Pressable
                key={t.slug}
                onPress={() =>
                  router.push({ pathname: '/chat', params: { space, topic: t.slug, topicName: t.name, name: group.name } })
                }
                accessibilityRole="button"
                accessibilityLabel={`#${t.name}${t.lastMessageAt ? `, last message ${ago(t.lastMessageAt)} ago` : ''}`}
                style={row}>
                <ThemedText themeColor="textSecondary" style={styles.hash}>
                  #
                </ThemedText>
                <ThemedText numberOfLines={1} style={styles.grow}>
                  {t.name}
                </ThemedText>
                {t.lastMessageAt && (
                  <ThemedText type="small" themeColor="textSecondary">
                    {ago(t.lastMessageAt)}
                  </ThemedText>
                )}
              </Pressable>
            ))}
          </View>
        )}

        {group && !isSubgroup && (
          <View style={styles.section}>
            <SectionHeader
              title="Subgroups"
              add="New subgroup"
              onAdd={() => router.push({ pathname: '/new-subgroup', params: { parent: space } })}
            />
            {group.subgroups?.map((sg) => {
              const detail = sg.viewerIsMember === false ? 'Not in it' : sg.secret ? 'Secret' : members(sg.memberCount);
              return (
                <Pressable
                  key={sg.space}
                  onPress={() => openGroup(sg)}
                  accessibilityRole="button"
                  accessibilityLabel={detail ? `${sg.name}, ${detail}` : sg.name}
                  style={row}>
                  <Avatar id={sg.space} name={sg.name} size="list" kind="group" />
                  <ThemedText numberOfLines={1} style={styles.grow}>
                    {sg.name}
                  </ThemedText>
                  {detail && (
                    <ThemedText type="small" themeColor="textSecondary">
                      {detail}
                    </ThemedText>
                  )}
                </Pressable>
              );
            })}
            {!group.subgroups?.length && (
              <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
                A smaller circle inside this group, with its own topics.
              </ThemedText>
            )}
          </View>
        )}
      </ScrollView>

      {group && !outsider && (
        <SafeAreaView edges={['bottom', 'left', 'right']} style={[styles.footer, { borderTopColor: theme.backgroundSelected }]}>
          <Pressable
            onPress={() => router.push({ pathname: '/group-settings', params: { space } })}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.settings,
              { backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement },
            ]}>
            <ThemedText type="smallBold">{isSubgroup ? 'Subgroup settings' : 'Group settings'}</ThemedText>
          </Pressable>
        </SafeAreaView>
      )}
    </ThemedView>
  );
}

/** A section's small heading and its "+". */
function SectionHeader({ title, add, onAdd }: { title: string; add: string; onAdd: () => void }) {
  return (
    <View style={styles.sectionHeader}>
      <ThemedText type="small" themeColor="textSecondary" accessibilityRole="header" style={styles.heading}>
        {title.toUpperCase()}
      </ThemedText>
      <Pressable onPress={onAdd} accessibilityRole="button" accessibilityLabel={add} hitSlop={Spacing.two} style={styles.add}>
        <ThemedText themeColor="textSecondary" style={styles.plus}>
          +
        </ThemedText>
      </Pressable>
    </View>
  );
}

function members(n: number | undefined): string | null {
  if (n === undefined) return null; // an API that doesn't count yet
  return n === 1 ? '1 member' : `${n} members`;
}

// "5m", "3h", "2d": how long since a topic's last message.
function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)}h`;
  return `${Math.round(mins / (24 * 60))}d`;
}

// A subgroup's space has its own key; a top-level group's is always "main".
function isSubgroupSpace(space: string): boolean {
  return !space.endsWith('/social.bspoke.group/main');
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: {
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.two,
    gap: Spacing.four,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  section: { gap: Spacing.half },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: Spacing.three },
  heading: { fontWeight: '600', letterSpacing: 0.5 },
  add: { minWidth: 44, minHeight: 32, alignItems: 'center', justifyContent: 'center' },
  plus: { fontSize: 22, lineHeight: 28 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    minHeight: 44,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.two + Spacing.half,
  },
  hash: { minWidth: 16, textAlign: 'center' },
  grow: { flex: 1 },
  note: { paddingHorizontal: Spacing.three },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: Spacing.three, paddingTop: Spacing.two + Spacing.half },
  settings: { minHeight: 48, borderRadius: Spacing.two + Spacing.one, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.two },
});

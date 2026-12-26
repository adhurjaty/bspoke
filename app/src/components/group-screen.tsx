import { router, useFocusEffect, useNavigation } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Share, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { DrawerButton } from '@/components/header-buttons';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  findGroup,
  getGroups,
  getInviteLink,
  getMembers,
  getReports,
  leaveGroup,
  removeMember,
  resetInviteLink,
  type Group,
  type InviteLink,
  type Member,
} from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { setLastGroup } from '@/lib/last-group';
import { openGroup } from '@/lib/nav';
import { useSession } from '@/lib/session';

/**
 * A group or subgroup: topics, subgroups (top-level groups only), members,
 * and for a top-level group's owner, the invite link. A non-secret subgroup
 * the viewer isn't in shows only its name.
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
  const [members, setMembers] = useState<Member[] | null>(null);
  const [link, setLink] = useState<InviteLink | null>(null);
  const [reportCount, setReportCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const isOwner = !!session && group?.owner === session.did;
  const isSubgroup = !!group?.parent;
  const outsider = group?.viewerIsMember === false;
  const kind = isSubgroup ? 'subgroup' : 'group';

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
      if (g.viewerIsMember === false) {
        setMembers(null);
        setError(null);
        return;
      }
      setMembers((await getMembers(session, space)).members);
      if (g.owner === session.did && !g.parent) setLink(await getInviteLink(session, space));
      if (g.owner === session.did) {
        const { reports } = await getReports(session, space);
        setReportCount(new Set(reports.map((r) => r.message.uri)).size);
      }
      setError(null);
    } catch (e) {
      setError(apiErrorMessage(e, 'load the group'));
    }
  }, [session, space]);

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

  // Runs an action that changes the group, showing its error if it fails.
  const act = async (action: string, fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      Alert.alert(`Couldn't ${action}`, apiErrorMessage(e, action));
    } finally {
      setBusy(false);
    }
  };

  const share = () => {
    if (!link || !group) return;
    Share.share({ message: `Join ${group.name} on bspoke: ${link.url}` });
  };

  const reset = () =>
    Alert.alert('Reset invite link?', 'The current link will stop working. Anyone who hasn’t joined yet will need the new one.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Reset',
        style: 'destructive',
        onPress: () => act('reset the link', async () => setLink(await resetInviteLink(session!, space))),
      },
    ]);

  const remove = (m: Member) =>
    Alert.alert(
      `Remove ${label(m)}?`,
      isSubgroup ? 'Their messages stay.' : 'Their messages stay. They can rejoin with a current invite link. They’ll also leave its subgroups.',
      [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () =>
          act('remove them', async () => {
            await removeMember(session!, space, m.did);
            setMembers((ms) => ms?.filter((x) => x.did !== m.did) ?? null);
          }),
      },
      ],
    );

  const leave = () =>
    Alert.alert(
      `Leave ${group?.name ?? 'this group'}?`,
      isSubgroup
        ? 'Your messages stay. There’s no way to rejoin a subgroup yet.'
        : 'Your messages stay. You can rejoin with a current invite link. You’ll also leave its subgroups.',
      [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Leave',
        style: 'destructive',
        onPress: () =>
          act(`leave the ${kind}`, async () => {
            await leaveGroup(session!, space);
            if (isSubgroup) router.back();
            else router.replace('/');
          }),
      },
      ],
    );

  // A top-level group's header (in the drawer) gets the group's square,
  // which opens the drawer; a subgroup's keeps its back button.
  const name = group?.name ?? '';
  const topLevel = !!group && !group.parent;
  useEffect(() => {
    navigation.setOptions({
      title: name,
      ...(topLevel && {
        headerLeft: () => (
          <DrawerButton label={name}>
            <Avatar id={space} name={name} size="header" kind="group" />
          </DrawerButton>
        ),
      }),
    });
  }, [navigation, name, topLevel, space]);

  if (!group && !error) {
    return (
      <ThemedView style={styles.container}>
        <ActivityIndicator style={styles.container} />
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.container}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        {error && <ThemedText type="small">{error}</ThemedText>}
        {group?.description ? <ThemedText themeColor="textSecondary">{group.description}</ThemedText> : null}

        {isSubgroup && (
          <ThemedText type="small" themeColor="textSecondary">
            {group?.secret ? 'Secret subgroup: only its members know it exists.' : 'Subgroup'}
          </ThemedText>
        )}
        {outsider && (
          <ThemedText type="small" themeColor="textSecondary">
            You’re not in this subgroup. Ask someone in it to add you.
          </ThemedText>
        )}

        {group && !outsider && (
          <>
            <View style={styles.sectionHeader}>
              <ThemedText type="smallBold">Topics</ThemedText>
              <Pressable
                onPress={() => router.push({ pathname: '/add-topic', params: { space, groupName: group.name } })}
                accessibilityRole="button"
                hitSlop={Spacing.two}>
                <ThemedText type="small" themeColor="textSecondary">
                  Add topic
                </ThemedText>
              </Pressable>
            </View>
            {(group.topics ?? [{ slug: 'general', name: 'general', pinned: true }]).map((t) => (
              <Pressable
                key={t.slug}
                onPress={() =>
                  router.push({ pathname: '/chat', params: { space, topic: t.slug, topicName: t.name, name: group.name } })
                }
                accessibilityRole="button"
                accessibilityLabel={`#${t.name}`}
                style={[styles.member, { backgroundColor: theme.backgroundElement }]}>
                <View style={styles.memberText}>
                  <ThemedText type="small" numberOfLines={1}>
                    # {t.name}
                  </ThemedText>
                </View>
                {t.lastMessageAt && (
                  <ThemedText type="small" themeColor="textSecondary">
                    {ago(t.lastMessageAt)}
                  </ThemedText>
                )}
              </Pressable>
            ))}
          </>
        )}

        {group && !isSubgroup && (
          <>
            <View style={styles.sectionHeader}>
              <ThemedText type="smallBold">Subgroups</ThemedText>
              <Pressable
                onPress={() => router.push({ pathname: '/new-subgroup', params: { parent: space } })}
                accessibilityRole="button"
                hitSlop={Spacing.two}>
                <ThemedText type="small" themeColor="textSecondary">
                  New subgroup
                </ThemedText>
              </Pressable>
            </View>
            {!group.subgroups?.length && (
              <ThemedText type="small" themeColor="textSecondary">
                A smaller circle inside this group, with its own chat.
              </ThemedText>
            )}
            {group.subgroups?.map((sg) => (
              <Pressable
                key={sg.space}
                onPress={() => openGroup(sg)}
                accessibilityRole="button"
                accessibilityLabel={sg.name}
                style={[styles.member, { backgroundColor: theme.backgroundElement }]}>
                <View style={styles.memberText}>
                  <ThemedText type="small" numberOfLines={1}>
                    {sg.name}
                  </ThemedText>
                  {(sg.secret || sg.viewerIsMember === false) && (
                    <ThemedText type="small" themeColor="textSecondary">
                      {sg.secret ? 'Secret' : 'You’re not in it'}
                    </ThemedText>
                  )}
                </View>
              </Pressable>
            ))}
          </>
        )}

        {isOwner && !isSubgroup && (
          <View style={[styles.card, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="smallBold">Invite link</ThemedText>
            <ThemedText type="small" themeColor="textSecondary" selectable>
              {link ? link.url : 'Loading…'}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Anyone with this link can join the group.
            </ThemedText>
            <View style={styles.row}>
              <Pressable
                onPress={share}
                disabled={!link || busy}
                accessibilityRole="button"
                style={[styles.button, { backgroundColor: theme.text, opacity: !link || busy ? 0.4 : 1 }]}>
                <ThemedText type="smallBold" style={{ color: theme.background }}>
                  Share link
                </ThemedText>
              </Pressable>
              <Pressable
                onPress={reset}
                disabled={!link || busy}
                accessibilityRole="button"
                style={[styles.button, styles.secondary, { borderColor: theme.text, opacity: !link || busy ? 0.4 : 1 }]}>
                <ThemedText type="smallBold">Reset link</ThemedText>
              </Pressable>
            </View>
          </View>
        )}

        {isOwner && (
          <Pressable
            onPress={() => router.push({ pathname: '/reports', params: { space } })}
            accessibilityRole="button"
            accessibilityLabel={`Reports${reportCount ? `, ${reportCount} open` : ''}`}
            style={[styles.member, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.memberText}>
              <ThemedText type="small">Reports</ThemedText>
            </View>
            <ThemedText type={reportCount ? 'smallBold' : 'small'} themeColor={reportCount ? undefined : 'textSecondary'}>
              {reportCount === null ? '' : reportCount === 0 ? 'None' : `${reportCount} open`}
            </ThemedText>
          </Pressable>
        )}

        {!outsider && <ThemedText type="smallBold">Members{members ? ` (${members.length})` : ''}</ThemedText>}
        {members?.map((m) => (
          <View key={m.did} style={[styles.member, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.memberText}>
              <ThemedText type="small" numberOfLines={1}>
                {label(m)}
                {m.did === session?.did ? ' (you)' : ''}
              </ThemedText>
              {m.isOwner && (
                <ThemedText type="small" themeColor="textSecondary">
                  Owner
                </ThemedText>
              )}
            </View>
            {isOwner && !m.isOwner && (
              <Pressable onPress={() => remove(m)} disabled={busy} accessibilityRole="button" hitSlop={Spacing.two}>
                <ThemedText type="small" themeColor="textSecondary">
                  Remove
                </ThemedText>
              </Pressable>
            )}
          </View>
        ))}

        {group && !isOwner && !outsider && (
          <Pressable
            onPress={leave}
            disabled={busy}
            accessibilityRole="button"
            style={[styles.button, styles.secondary, styles.leave, { borderColor: theme.text, opacity: busy ? 0.4 : 1 }]}>
            <ThemedText type="smallBold">Leave {kind}</ThemedText>
          </Pressable>
        )}
      </ScrollView>
    </ThemedView>
  );
}

// "5m", "3h", "2d": how long since a topic's last message.
function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)}h`;
  return `${Math.round(mins / (24 * 60))}d`;
}

function label(m: Member): string {
  return m.handle ? `@${m.handle}` : m.did;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: Spacing.three, gap: Spacing.three },
  card: { borderRadius: Spacing.three, padding: Spacing.three, gap: Spacing.two },
  row: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.one },
  button: { flex: 1, borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
  secondary: { borderWidth: 1 },
  leave: { flex: 0, marginTop: Spacing.three },
  // Wraps, so the action moves under the heading at large text sizes.
  sectionHeader: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.two, justifyContent: 'space-between', alignItems: 'center' },
  member: { borderRadius: Spacing.three, padding: Spacing.three, flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  memberText: { flex: 1, gap: Spacing.half },
});

// A subgroup's space has its own key; a top-level group's is always "main".
function isSubgroupSpace(space: string): boolean {
  return !space.endsWith('/social.bspoke.group/main');
}

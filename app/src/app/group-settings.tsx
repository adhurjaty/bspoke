import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Share, StyleSheet, View } from 'react-native';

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
import { useSession } from '@/lib/session';

/**
 * A group's or subgroup's settings, from the button at the bottom of its
 * screen: for the owner, the invite link (top-level groups), reports and
 * removing members; for everyone, the members and Leave. (T6 restyles it
 * and adds renaming.)
 */
export default function GroupSettings() {
  const { space } = useLocalSearchParams<{ space: string }>();
  const { state } = useSession();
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
  const kind = isSubgroup ? 'subgroup' : 'group';

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const { groups } = await getGroups(session);
      const g = findGroup(groups, space);
      setGroup(g);
      if (!g || g.viewerIsMember === false) {
        setError('This group isn’t available to you.');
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
              // A subgroup: back past its screen to the group. A group: the
              // opener picks another one.
              if (isSubgroup) router.dismiss(2);
              else router.replace('/');
            }),
        },
      ],
    );

  if (!group && !error) {
    return (
      <ThemedView style={styles.container}>
        <ActivityIndicator style={styles.container} />
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: isSubgroup ? 'Subgroup settings' : 'Group settings' }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        {error && <ThemedText type="small">{error}</ThemedText>}
        {group && <ThemedText type="subtitle">{group.name}</ThemedText>}
        {group?.description ? <ThemedText themeColor="textSecondary">{group.description}</ThemedText> : null}
        {isSubgroup && (
          <ThemedText type="small" themeColor="textSecondary">
            {group?.secret ? 'Secret subgroup: only its members know it exists.' : 'Subgroup'}
          </ThemedText>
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

        {members && <ThemedText type="smallBold">Members ({members.length})</ThemedText>}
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

        {group && members && !isOwner && (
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
  member: { borderRadius: Spacing.three, padding: Spacing.three, flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  memberText: { flex: 1, gap: Spacing.half },
});

import * as ImagePicker from 'expo-image-picker';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, Share, StyleSheet, TextInput, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { KeyboardScrollView } from '@/components/keyboard-scroll-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  deleteIcon,
  findGroup,
  getGroups,
  getInviteLink,
  getMembers,
  getReports,
  leaveGroup,
  putIcon,
  removeMember,
  resetInviteLink,
  updateGroup,
  type Group,
  type InviteLink,
  type Member,
} from '@/lib/api';
import { AVATAR_COLORS } from '@/lib/avatar';
import { apiErrorMessage } from '@/lib/errors';
import { prepareIcon } from '@/lib/images';
import { personName } from '@/lib/names';
import { useSession } from '@/lib/session';

// The reports badge: the avatars' orange, which passes AA with white text.
const BADGE = AVATAR_COLORS[2];

/**
 * A group's or subgroup's settings, as in the mockups. The owner edits the
 * name and description, shares or resets the invite link (top-level
 * groups), opens Reports and removes members. Everyone else sees the group
 * and its members, and can leave.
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
  // The name and description as edited; null until the owner changes them.
  const [draft, setDraft] = useState<{ name: string; description: string } | null>(null);
  const [saved, setSaved] = useState(false);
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

  const name = draft?.name ?? group?.name ?? '';
  const description = draft?.description ?? group?.description ?? '';
  const changed =
    !!draft && !!group && (draft.name.trim() !== group.name || draft.description.trim() !== (group.description ?? ''));
  const canSave = changed && name.trim().length > 0 && !busy;
  const edit = (field: 'name' | 'description', value: string) => {
    setSaved(false);
    setDraft({ name, description, [field]: value });
  };
  const save = () =>
    act('save the changes', async () => {
      const g = await updateGroup(session!, {
        space,
        name: name.trim(),
        description: description.trim() || undefined,
      });
      setGroup((old) => (old ? { ...old, name: g.name, description: g.description } : old));
      setDraft(null);
      setSaved(true);
    });

  // The icon (M8-D6): picked, cropped square, sent at 512 px.
  const changeIcon = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 1,
      exif: false,
    });
    if (result.canceled) return;
    act('change the icon', async () => {
      const g = await putIcon(session!, space, await prepareIcon(result.assets[0].uri));
      setGroup((old) => (old ? { ...old, icon: g.icon } : old));
    });
  };
  const removeIcon = () =>
    Alert.alert('Remove the icon?', 'The group’s initials show instead.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () =>
          act('remove the icon', async () => {
            await deleteIcon(session!, space);
            setGroup((old) => (old ? { ...old, icon: undefined } : old));
          }),
      },
    ]);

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

  const header = (
    <Stack.Screen
      options={{
        title: 'Settings',
        // Back says where it goes, as in the mockups.
        headerBackButtonDisplayMode: 'default',
        headerBackTitle: group?.name,
      }}
    />
  );

  if (!group && !error) {
    return (
      <ThemedView style={styles.container}>
        {header}
        <ActivityIndicator style={styles.container} />
      </ThemedView>
    );
  }

  const card = [styles.card, { backgroundColor: theme.backgroundElement }];
  const input = [styles.input, { color: theme.text, backgroundColor: theme.background }];

  return (
    <ThemedView style={styles.container}>
      {header}
      <KeyboardScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        {error && <ThemedText type="small">{error}</ThemedText>}

        {group && isOwner && (
          <View style={styles.section}>
            <Label>{isSubgroup ? 'Subgroup' : 'Group'}</Label>
            <View style={card}>
              <View style={styles.nameRow}>
                <Pressable
                  onPress={changeIcon}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={group.icon ? 'Change icon' : 'Add an icon'}>
                  <Avatar id={space} name={name || group.name} size="large" kind="group" icon={group.icon} />
                </Pressable>
                <View style={styles.grow}>
                  <ThemedText type="small" themeColor="textSecondary">
                    Name
                  </ThemedText>
                  <TextInput
                    value={name}
                    onChangeText={(v) => edit('name', v)}
                    maxLength={64}
                    editable={!busy}
                    accessibilityLabel="Group name"
                    style={input}
                  />
                </View>
              </View>
              <View style={styles.iconLinks}>
                <Pressable onPress={changeIcon} disabled={busy} accessibilityRole="button" hitSlop={Spacing.one}>
                  <ThemedText type="small" style={{ color: theme.accent }}>
                    {group.icon ? 'Change icon' : 'Add an icon'}
                  </ThemedText>
                </Pressable>
                {group.icon && (
                  <Pressable onPress={removeIcon} disabled={busy} accessibilityRole="button" hitSlop={Spacing.one}>
                    <ThemedText type="small" style={{ color: theme.accent }}>
                      Remove icon
                    </ThemedText>
                  </Pressable>
                )}
              </View>
              <View>
                <ThemedText type="small" themeColor="textSecondary">
                  Description
                </ThemedText>
                <TextInput
                  value={description}
                  onChangeText={(v) => edit('description', v)}
                  placeholder="What it’s for (optional)"
                  placeholderTextColor={theme.textSecondary}
                  maxLength={300}
                  multiline
                  editable={!busy}
                  accessibilityLabel="Description"
                  style={input}
                />
              </View>
              {(changed || saved) && (
                <Pressable
                  onPress={save}
                  disabled={!canSave}
                  accessibilityRole="button"
                  style={[styles.button, { backgroundColor: theme.text, opacity: canSave ? 1 : 0.4 }]}>
                  {busy && changed ? (
                    <ActivityIndicator color={theme.background} />
                  ) : (
                    <ThemedText type="smallBold" style={{ color: theme.background }}>
                      {changed ? 'Save' : 'Saved'}
                    </ThemedText>
                  )}
                </Pressable>
              )}
            </View>
          </View>
        )}

        {group && !isOwner && (
          <View style={[card, styles.nameRow]}>
            <Avatar id={space} name={group.name} size="large" kind="group" icon={group.icon} />
            <View style={styles.grow}>
              <ThemedText type="smallBold" style={styles.title}>
                {group.name}
              </ThemedText>
              {group.description ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {group.description}
                </ThemedText>
              ) : null}
              {isSubgroup && (
                <ThemedText type="small" themeColor="textSecondary">
                  {group.secret ? 'Secret subgroup: only its members know it exists.' : 'Subgroup'}
                </ThemedText>
              )}
            </View>
          </View>
        )}

        {isOwner && !isSubgroup && (
          <View style={styles.section}>
            <Label>Invite link</Label>
            <View style={card}>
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
                  style={[styles.button, styles.grow, { backgroundColor: theme.text, opacity: !link || busy ? 0.4 : 1 }]}>
                  <ThemedText type="smallBold" style={{ color: theme.background }}>
                    Share link
                  </ThemedText>
                </Pressable>
                <Pressable
                  onPress={reset}
                  disabled={!link || busy}
                  accessibilityRole="button"
                  style={[
                    styles.button,
                    styles.grow,
                    styles.outline,
                    { borderColor: theme.backgroundSelected, backgroundColor: theme.background, opacity: !link || busy ? 0.4 : 1 },
                  ]}>
                  <ThemedText type="smallBold">Reset link</ThemedText>
                </Pressable>
              </View>
            </View>
          </View>
        )}

        {isOwner && (
          <Pressable
            onPress={() => router.push({ pathname: '/reports', params: { space } })}
            accessibilityRole="button"
            accessibilityLabel={`Reports${reportCount ? `, ${reportCount} open` : ', none open'}`}
            style={[card, styles.reports]}>
            <ThemedText style={styles.grow}>Reports</ThemedText>
            {reportCount ? (
              <View style={[styles.badge, { backgroundColor: BADGE }]}>
                <ThemedText type="smallBold" style={styles.badgeText}>
                  {reportCount} open
                </ThemedText>
              </View>
            ) : (
              <ThemedText type="small" themeColor="textSecondary">
                {reportCount === 0 ? 'None' : ''}
              </ThemedText>
            )}
            <SymbolView
              name={{ ios: 'chevron.right', android: 'chevron_right' }}
              size={16}
              tintColor={theme.textSecondary}
            />
          </Pressable>
        )}

        {members && (
          <View style={styles.section}>
            <Label>{`Members (${members.length})`}</Label>
            <View style={[card, styles.list]}>
              {members.map((m, i) => (
                <View
                  key={m.did}
                  style={[styles.member, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.backgroundSelected }]}>
                  <Avatar id={m.did} name={m.displayName || m.handle || m.did} size="person" kind="person" />
                  <View style={styles.grow}>
                    <ThemedText type="small" numberOfLines={1}>
                      {label(m)}
                      {m.did === session?.did ? ' (you)' : ''}
                    </ThemedText>
                    {/* The handle under an alias: an alias can be copied, a handle can't. */}
                    {(m.isOwner || (m.displayName && m.handle)) && (
                      <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                        {[m.displayName && m.handle ? `@${m.handle}` : null, m.isOwner ? 'Owner' : null].filter(Boolean).join(' · ')}
                      </ThemedText>
                    )}
                  </View>
                  {isOwner && !m.isOwner && (
                    <Pressable
                      onPress={() => remove(m)}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${label(m)}`}
                      hitSlop={Spacing.two}
                      style={styles.remove}>
                      <ThemedText type="small" style={{ color: theme.accent }}>
                        Remove
                      </ThemedText>
                    </Pressable>
                  )}
                </View>
              ))}
            </View>
          </View>
        )}

        {group && members && !isOwner && (
          <Pressable
            onPress={leave}
            disabled={busy}
            accessibilityRole="button"
            style={[styles.button, styles.leave, { borderColor: theme.dangerBorder, opacity: busy ? 0.4 : 1 }]}>
            <ThemedText type="smallBold" style={{ color: theme.danger }}>
              Leave {kind}
            </ThemedText>
          </Pressable>
        )}
      </KeyboardScrollView>
    </ThemedView>
  );
}

/** A section's small grey heading. */
function Label({ children }: { children: string }) {
  return (
    <ThemedText type="small" themeColor="textSecondary" accessibilityRole="header" style={styles.label}>
      {children.toUpperCase()}
    </ThemedText>
  );
}

function label(m: Member): string {
  return personName(m);
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: {
    padding: Spacing.three,
    gap: Spacing.three + Spacing.half,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  section: { gap: Spacing.two },
  label: { fontWeight: '600', letterSpacing: 0.5 },
  card: { borderRadius: 14, paddingVertical: Spacing.three - Spacing.half, paddingHorizontal: Spacing.three, gap: Spacing.two + Spacing.half },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  iconLinks: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.four },
  title: { fontSize: 17 },
  grow: { flex: 1 },
  input: { borderRadius: Spacing.two, paddingVertical: Spacing.two, paddingHorizontal: Spacing.two + Spacing.half, fontSize: 16, marginTop: Spacing.half },
  row: { flexDirection: 'row', gap: Spacing.two + Spacing.half },
  button: { minHeight: 44, borderRadius: Spacing.two + Spacing.half, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Spacing.three },
  outline: { borderWidth: 1 },
  reports: { flexDirection: 'row', alignItems: 'center', minHeight: 48 },
  badge: { borderRadius: 999, paddingVertical: Spacing.half, paddingHorizontal: Spacing.two + Spacing.half },
  badgeText: { color: '#FFFFFF' },
  list: { gap: 0, paddingVertical: Spacing.one },
  member: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 52 },
  remove: { minHeight: 44, justifyContent: 'center' },
  leave: { borderWidth: 1, minHeight: 48, borderRadius: Spacing.three - Spacing.one, marginTop: Spacing.three },
});

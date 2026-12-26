import { router, useFocusEffect } from 'expo-router';
import { DrawerContentScrollView, type DrawerContentComponentProps } from 'expo-router/drawer';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { Avatar } from '@/components/avatar';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getGroups, type Group } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { openGroup } from '@/lib/nav';
import { useSession } from '@/lib/session';

/** The drawer: Home, your top-level groups (the open one marked), New group. */
export function GroupDrawer({ state, navigation }: DrawerContentComponentProps) {
  const { state: session } = useSession();
  const theme = useTheme();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = state.routes[state.index];
  const currentSpace = current.name === 'g/[space]' ? (current.params as { space?: string } | undefined)?.space : undefined;
  const onHome = current.name === 'home';

  // The drawer is rendered with its screens, so this runs when they gain
  // focus: often enough to pick up a group created or left since.
  useFocusEffect(
    useCallback(() => {
      if (session.status !== 'signedIn') return;
      let live = true;
      getGroups(session.session).then(
        (r) => {
          if (!live) return;
          setGroups(r.groups);
          setError(null);
        },
        (e) => live && setError(apiErrorMessage(e, 'load your groups')),
      );
      return () => {
        live = false;
      };
    }, [session]),
  );

  const go = (fn: () => void) => {
    navigation.closeDrawer();
    fn();
  };
  const row = (selected: boolean) => [styles.row, selected && { backgroundColor: theme.backgroundSelected }];

  return (
    <DrawerContentScrollView contentContainerStyle={styles.content}>
      <Pressable
        onPress={() => go(() => router.navigate('/home'))}
        accessibilityRole="button"
        accessibilityState={{ selected: onHome }}
        style={row(onHome)}>
        <ThemedText type="smallBold">Home</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Latest from all your groups
        </ThemedText>
      </Pressable>
      <ThemedText type="small" themeColor="textSecondary" style={styles.heading}>
        Groups
      </ThemedText>
      {error && <ThemedText type="small">{error}</ThemedText>}
      {groups?.map((g) => (
        <Pressable
          key={g.space}
          onPress={() => go(() => openGroup(g))}
          accessibilityRole="button"
          accessibilityState={{ selected: g.space === currentSpace }}
          style={[...row(g.space === currentSpace), styles.group]}>
          <Avatar id={g.space} name={g.name} size="header" kind="group" />
          <ThemedText type="smallBold" numberOfLines={1} style={styles.name}>
            {g.name}
          </ThemedText>
        </Pressable>
      ))}
      <Pressable onPress={() => go(() => router.push('/new'))} accessibilityRole="button" style={[styles.row, styles.group]}>
        <ThemedText type="smallBold">+ New group</ThemedText>
      </Pressable>
    </DrawerContentScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: Spacing.two, gap: Spacing.one },
  row: { borderRadius: Spacing.three, padding: Spacing.three, gap: Spacing.half },
  group: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingVertical: Spacing.two },
  name: { flex: 1 },
  heading: { paddingHorizontal: Spacing.three, paddingTop: Spacing.three },
});

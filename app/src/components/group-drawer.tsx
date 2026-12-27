import { router } from 'expo-router';
import { DrawerContentScrollView, useDrawerStatus, type DrawerContentComponentProps } from 'expo-router/drawer';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { HomeTile } from '@/components/header-buttons';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getGroups, type Group } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { openGroup } from '@/lib/nav';
import { useSession } from '@/lib/session';

const TILE = 40;

/**
 * The drawer, as in the mockups: Home, your top-level groups (the open one
 * marked) with their member counts, and New group at the bottom.
 */
export function GroupDrawer({ state, navigation }: DrawerContentComponentProps) {
  const { state: session } = useSession();
  const theme = useTheme();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = state.routes[state.index];
  const currentSpace = current.name === 'g/[space]' ? (current.params as { space?: string } | undefined)?.space : undefined;
  const onHome = current.name === 'home';

  // Loads on every opening, so a group created, left or renamed since
  // shows. (The drawer stays focused while its screens change, so a focus
  // effect would run only once.)
  const open = useDrawerStatus() === 'open';
  useEffect(() => {
    if (!open || session.status !== 'signedIn') return;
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
  }, [open, session]);

  const go = (fn: () => void) => {
    navigation.closeDrawer();
    fn();
  };
  const item = (selected: boolean) =>
    ({ pressed }: { pressed: boolean }) => [
      styles.item,
      selected ? { backgroundColor: theme.accentSoft } : pressed && { backgroundColor: theme.backgroundElement },
    ];

  return (
    <DrawerContentScrollView contentContainerStyle={styles.content}>
      <ThemedText style={styles.brand} accessibilityRole="header">
        bspoke
      </ThemedText>

      <Pressable
        onPress={() => go(() => router.navigate('/home'))}
        accessibilityRole="button"
        accessibilityLabel="Home, latest from all your groups"
        accessibilityState={{ selected: onHome }}
        style={item(onHome)}>
        <HomeTile />
        <View style={styles.grow}>
          <ThemedText style={styles.name}>Home</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Latest from all your groups
          </ThemedText>
        </View>
      </Pressable>

      <View style={styles.section}>
        <ThemedText type="small" themeColor="textSecondary" accessibilityRole="header" style={styles.heading}>
          GROUPS
        </ThemedText>
        {error && (
          <ThemedText type="small" style={styles.heading}>
            {error}
          </ThemedText>
        )}
        {groups?.map((g) => {
          const selected = g.space === currentSpace;
          const count = g.memberCount === undefined ? null : g.memberCount === 1 ? '1 member' : `${g.memberCount} members`;
          return (
            <Pressable
              key={g.space}
              onPress={() => go(() => openGroup(g))}
              accessibilityRole="button"
              accessibilityLabel={count ? `${g.name}, ${count}` : g.name}
              accessibilityState={{ selected }}
              style={item(selected)}>
              <Avatar id={g.space} name={g.name} size="header" kind="group" icon={g.icon} />
              <View style={styles.grow}>
                <ThemedText numberOfLines={1} style={[styles.name, !selected && styles.regular]}>
                  {g.name}
                </ThemedText>
                {count && (
                  <ThemedText type="small" themeColor="textSecondary">
                    {count}
                  </ThemedText>
                )}
              </View>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.grow} />
      <Pressable
        onPress={() => go(() => router.push('/new'))}
        accessibilityRole="button"
        accessibilityLabel="New group"
        style={item(false)}>
        <View style={[styles.tile, styles.dashed, { borderColor: theme.accentBorder }]}>
          <ThemedText style={[styles.plus, { color: theme.accent }]}>+</ThemedText>
        </View>
        <ThemedText style={[styles.name, { color: theme.accent }]}>New group</ThemedText>
      </Pressable>
    </DrawerContentScrollView>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, paddingHorizontal: Spacing.two + Spacing.one, paddingBottom: Spacing.four, gap: Spacing.three },
  brand: { fontSize: 22, lineHeight: 28, fontWeight: '800', paddingHorizontal: Spacing.three },
  section: { gap: Spacing.half },
  heading: { fontWeight: '600', letterSpacing: 0.5, paddingHorizontal: Spacing.three, paddingBottom: Spacing.one },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.two + Spacing.half,
    borderRadius: Spacing.three - Spacing.one,
  },
  tile: { width: TILE, height: TILE, borderRadius: TILE / 4, alignItems: 'center', justifyContent: 'center' },
  dashed: { borderWidth: 1.5, borderStyle: 'dashed' },
  plus: { fontSize: 22, lineHeight: 26 },
  grow: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600' },
  regular: { fontWeight: '400' },
});

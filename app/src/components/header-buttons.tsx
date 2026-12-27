import { router, useNavigation } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { ThemedText } from '@/components/themed-text';
import { HeaderMaxFontScale, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getHandle } from '@/lib/handle';
import { useMyAlias } from '@/lib/my-profile';
import { shortName } from '@/lib/names';
import { useSession } from '@/lib/session';

/** Opens the group drawer; it shows the group's square (or Home's house). */
export function DrawerButton({ label, children }: { label: string; children: React.ReactNode }) {
  const navigation = useNavigation();
  return (
    <Pressable
      onPress={() => navigation.dispatch({ type: 'OPEN_DRAWER' })}
      accessibilityRole="button"
      accessibilityLabel={`${label}. Open the group list`}
      hitSlop={Spacing.two}
      style={styles.left}>
      {children}
    </Pressable>
  );
}

/** Home's tile: a house where a group has its square. */
export function HomeTile() {
  const theme = useTheme();
  return (
    <View style={[styles.tile, { backgroundColor: theme.backgroundElement }]}>
      <SymbolView name={{ ios: 'house', android: 'home' }} size={20} tintColor={theme.text} />
    </View>
  );
}

/**
 * The header's title: a group's name with its member count under it (once
 * the API sends one), or another screen's name with a line about it. The
 * bar doesn't grow, so at large text sizes the second line goes.
 */
export function GroupTitle({ name, count, subtitle }: { name: string; count?: number; subtitle?: string }) {
  const { fontScale } = useWindowDimensions();
  const under =
    fontScale >= 1.3 ? undefined : count !== undefined ? (count === 1 ? '1 member' : `${count} members`) : subtitle;
  return (
    <View style={styles.title} accessible accessibilityRole="header">
      <ThemedText
        type="smallBold"
        numberOfLines={1}
        maxFontSizeMultiplier={HeaderMaxFontScale}
        style={[styles.name, under !== undefined && styles.nameTight]}>
        {name}
      </ThemedText>
      {under !== undefined && (
        <ThemedText
          type="small"
          themeColor="textSecondary"
          numberOfLines={1}
          style={styles.under}>
          {under}
        </ThemedText>
      )}
    </View>
  );
}

/**
 * Your name and avatar at top right: open your settings. At large text
 * sizes the name goes, so the group's name keeps the room.
 */
export function YouButton() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  const [handle, setHandle] = useState<string | null>(null);
  const alias = useMyAlias(session);
  useEffect(() => {
    if (!session) return;
    let current = true;
    getHandle(session).then(
      (h) => current && setHandle(h),
      () => {}, // "You" will do
    );
    return () => {
      current = false;
    };
  }, [session]);
  return (
    <Pressable
      onPress={() => router.push('/settings')}
      accessibilityRole="button"
      accessibilityLabel="Your settings"
      hitSlop={Spacing.two}
      style={[styles.right, { backgroundColor: theme.backgroundElement }]}>
      {fontScale < 1.3 && (
        <ThemedText type="smallBold" numberOfLines={1} maxFontSizeMultiplier={HeaderMaxFontScale} style={styles.handle}>
          {shortName(alias, handle)}
        </ThemedText>
      )}
      {session && <Avatar id={session.did} name={alias || handle || '?'} size="person" kind="person" />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  left: { paddingHorizontal: Spacing.three },
  // The pill from the mockups: name, then avatar, on a grey capsule.
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginHorizontal: Spacing.three,
    paddingVertical: Spacing.one,
    paddingLeft: Spacing.two + Spacing.half,
    paddingRight: Spacing.one,
    borderRadius: 999,
    maxWidth: 160,
  },
  handle: { flexShrink: 1 },
  title: { flexShrink: 1 },
  tile: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: 17 },
  // Tight lines, so both fit in the bar.
  nameTight: { lineHeight: 20 },
  under: { fontSize: 13, lineHeight: 16 },
});

import { router, useNavigation } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { HeaderMaxFontScale, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getHandle } from '@/lib/handle';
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

/** A placeholder square with the first letter (T3 brings real avatars). */
export function Square({ name }: { name: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.square, { backgroundColor: theme.backgroundSelected }]}>
      <ThemedText type="smallBold" maxFontSizeMultiplier={HeaderMaxFontScale}>
        {[...name.trim()][0]?.toUpperCase() ?? '?'}
      </ThemedText>
    </View>
  );
}

/** Your name at top right: opens your settings. */
export function YouButton() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const [handle, setHandle] = useState<string | null>(null);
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
      style={styles.right}>
      <ThemedText type="small" numberOfLines={1} maxFontSizeMultiplier={HeaderMaxFontScale} style={styles.handle}>
        {handle ? `@${handle.split('.')[0]}` : 'You'}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  left: { paddingHorizontal: Spacing.three },
  right: { paddingHorizontal: Spacing.three, maxWidth: 140 },
  square: { width: 32, height: 32, borderRadius: Spacing.two, alignItems: 'center', justifyContent: 'center' },
  handle: { flexShrink: 1 },
});

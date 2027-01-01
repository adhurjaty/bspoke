import { type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, useColorScheme, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type SheetAction = { label: string; destructive?: boolean; /** Marked as the current choice. */ selected?: boolean; onPress: () => void };

/**
 * A bottom sheet of actions with Cancel. Android's Alert shows at most three
 * buttons, which a message's actions can outgrow.
 */
export function ActionSheet({
  title,
  header,
  actions,
  onClose,
}: {
  title?: string;
  /** Shown under the title, above the actions (e.g. quick reactions). */
  header?: ReactNode;
  actions: SheetAction[] | null; // null: hidden
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // On a black screen the page color has no edge; dark mode raises the sheet.
  const dark = useColorScheme() === 'dark';
  return (
    <Modal visible={actions !== null} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={[styles.backdrop, dark && styles.backdropDark]} onPress={onClose} accessibilityLabel="Close">
        <View
          style={[
            styles.sheet,
            { backgroundColor: dark ? theme.backgroundElement : theme.background, marginTop: insets.top },
          ]}
          onStartShouldSetResponder={() => true}>
          {/* Scrolls when the largest text sizes make it taller than the screen. */}
          <ScrollView bounces={false} contentContainerStyle={{ paddingBottom: insets.bottom + Spacing.two }}>
            {title ? (
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={2} style={styles.title}>
                {title}
              </ThemedText>
            ) : null}
            {header}
            {actions?.map((a) => (
              <Pressable
                key={a.label}
                onPress={() => {
                  onClose();
                  a.onPress();
                }}
                accessibilityRole="button"
                accessibilityLabel={a.label}
                accessibilityState={a.selected === undefined ? undefined : { selected: a.selected }}
                style={[styles.action, { borderTopColor: theme.backgroundSelected }]}>
                <ThemedText style={[styles.label, a.destructive && styles.destructive, a.selected && styles.selected]}>
                  {a.label}
                  {a.selected ? '  ✓' : ''}
                </ThemedText>
              </Pressable>
            ))}
            <Pressable onPress={onClose} accessibilityRole="button" style={[styles.action, { borderTopColor: theme.backgroundSelected }]}>
              <ThemedText type="smallBold">Cancel</ThemedText>
            </Pressable>
          </ScrollView>
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)' },
  backdropDark: { backgroundColor: 'rgba(0,0,0,0.6)' },
  // flexShrink lets it stop at the top inset, so the ScrollView inside scrolls.
  sheet: { flexShrink: 1, borderTopLeftRadius: Spacing.three, borderTopRightRadius: Spacing.three, paddingTop: Spacing.two },
  title: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.two, textAlign: 'center' },
  action: { paddingVertical: Spacing.three, alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth },
  label: { textAlign: 'center' },
  destructive: { color: '#D93025' },
  selected: { fontWeight: '600' },
});

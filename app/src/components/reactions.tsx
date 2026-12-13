// Reactions UI (M7 T5): the chips under a message, the quick row in its
// long-press sheet, and the full picker. The picker is a built-in grid of
// common emoji plus a field for any other (the keyboard's emoji): no
// maintained picker library supports this SDK yet.
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, TextInput, useColorScheme, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { MessageView } from '@/lib/api';
import { isMine } from '@/lib/reactions';

const CELL = 48; // a picker cell's smallest width, and its height

export const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🎉'];

const SECTIONS: { title: string; emoji: string[] }[] = [
  {
    title: 'Faces',
    emoji: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😝 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 😴 😷 🤒 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 💀 💩 🤡 👻 👽 🤖'.split(' '),
  },
  {
    title: 'Hands and people',
    emoji: '👍 👎 👏 🙌 👐 🤲 🤝 🙏 ✌️ 🤞 🤟 🤘 👌 🤌 🤏 👈 👉 👆 👇 ☝️ ✋ 🤚 👋 🤙 💪 🫶 👀 🧠 🫡 🤷 🤦 🙋 💃 🕺 🏃'.split(' '),
  },
  {
    title: 'Hearts and symbols',
    emoji: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💯 💢 💥 💫 💦 💨 🔥 ✨ ⭐ 🌟 ⚡ ✅ ❌ ❓ ❗ ‼️ ⁉️ 🆗 🆒 🆕 🔝'.split(' '),
  },
  {
    title: 'Animals and nature',
    emoji: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🦆 🦉 🐝 🦋 🐢 🐍 🐙 🦀 🐬 🐳 🦈 🌸 🌹 🌻 🌈 ☀️ 🌙 ❄️ ☔'.split(' '),
  },
  {
    title: 'Food and drink',
    emoji: '🍎 🍌 🍉 🍓 🍒 🍑 🥑 🌶️ 🌽 🥕 🍞 🧀 🍔 🍟 🍕 🌭 🌮 🌯 🍣 🍜 🍝 🍦 🍩 🍪 🎂 🍰 🍫 🍿 ☕ 🍵 🍺 🍻 🥂 🍷 🍸 🥤'.split(' '),
  },
  {
    title: 'Activities and things',
    emoji: '🎉 🎊 🎈 🎁 🏆 🥇 ⚽ 🏀 🏈 ⚾ 🎾 🏐 🎮 🎲 🎯 🎵 🎶 🎸 🎤 🎬 📷 📱 💻 💡 📌 📅 💰 💸 🚗 ✈️ 🚀 🏠 ⏰ 🛒 🔑 🎓'.split(' '),
  },
];

/** The chips under a message: emoji and count, highlighted when yours. */
export function ReactionChips({ m, me, onToggle }: { m: MessageView; me?: string; onToggle: (emoji: string) => void }) {
  const theme = useTheme();
  if (!m.reactions?.length) return null;
  return (
    <View style={styles.chips}>
      {m.reactions.map((r) => {
        const mine = !!me && isMine(m, r.emoji, me);
        return (
          <Pressable
            key={r.emoji}
            onPress={() => onToggle(r.emoji)}
            accessibilityRole="button"
            accessibilityState={{ selected: mine }}
            accessibilityLabel={`${r.emoji}, ${r.count}${mine ? ', including you' : ''}`}
            accessibilityHint={mine ? 'Double-tap to take yours back' : 'Double-tap to react with this too'}
            hitSlop={Spacing.one}
            style={[
              styles.chip,
              { backgroundColor: mine ? theme.backgroundSelected : theme.backgroundElement, borderColor: mine ? theme.textSecondary : 'transparent' },
            ]}>
            <ThemedText type="small">
              {r.emoji} {r.count}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The six quick reactions and "more", for the top of a message's sheet. */
export function QuickReactions({ m, me, onPick, onMore }: { m: MessageView; me?: string; onPick: (emoji: string) => void; onMore: () => void }) {
  const theme = useTheme();
  // Dark mode raises the sheet to backgroundElement, so the button goes one up.
  const dark = useColorScheme() === 'dark';
  return (
    <View style={styles.quick}>
      {QUICK.map((e) => {
        const mine = !!me && isMine(m, e, me);
        return (
          <Pressable
            key={e}
            onPress={() => onPick(e)}
            accessibilityRole="button"
            accessibilityState={{ selected: mine }}
            accessibilityLabel={mine ? `Take back ${e}` : `React with ${e}`}
            style={[styles.quickButton, mine && { backgroundColor: theme.backgroundSelected }]}>
            <ThemedText style={styles.quickEmoji}>{e}</ThemedText>
          </Pressable>
        );
      })}
      <Pressable
        onPress={onMore}
        accessibilityRole="button"
        accessibilityLabel="More emoji"
        style={[styles.quickButton, { backgroundColor: dark ? theme.backgroundSelected : theme.backgroundElement }]}>
        <ThemedText type="smallBold" themeColor="textSecondary">
          •••
        </ThemedText>
      </Pressable>
    </View>
  );
}

/** The full picker. onPick returns an error to show (e.g. not one emoji), or null to close. */
export function EmojiPicker({ visible, onPick, onClose }: { visible: boolean; onPick: (emoji: string) => string | null; onClose: () => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const dark = useColorScheme() === 'dark';
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Cells share the row's width evenly, so the grid fills it edge to edge.
  const [cellWidth, setCellWidth] = useState(CELL);
  const close = () => {
    setTyped('');
    setError(null);
    onClose();
  };
  const pick = (e: string) => {
    const err = onPick(e);
    if (err) setError(err);
    else close();
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <Pressable style={[styles.backdrop, dark && styles.backdropDark]} onPress={close} accessibilityLabel="Close">
        <View
          style={[styles.sheet, { backgroundColor: dark ? theme.backgroundElement : theme.background, paddingBottom: insets.bottom + Spacing.two }]}
          onStartShouldSetResponder={() => true}>
          <View style={styles.pickerTop}>
            <TextInput
              value={typed}
              onChangeText={(t) => {
                setTyped(t);
                setError(null);
              }}
              onSubmitEditing={() => typed.trim() && pick(typed.trim())}
              placeholder="Type any emoji"
              placeholderTextColor={theme.textSecondary}
              returnKeyType="done"
              accessibilityLabel="Type any emoji"
              style={[styles.typed, { color: theme.text, backgroundColor: dark ? theme.background : theme.backgroundElement }]}
            />
            <Pressable onPress={close} accessibilityRole="button" hitSlop={Spacing.two}>
              <ThemedText type="smallBold">Cancel</ThemedText>
            </Pressable>
          </View>
          {error && (
            <ThemedText type="small" style={styles.error}>
              {error}
            </ThemedText>
          )}
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.grid}
            onLayout={(e) => {
              const w = e.nativeEvent.layout.width - 2 * Spacing.two; // the grid's padding
              setCellWidth(w / Math.max(1, Math.floor(w / CELL)));
            }}>
            {SECTIONS.map((s) => (
              <View key={s.title} style={styles.section}>
                <ThemedText type="small" themeColor="textSecondary" accessibilityRole="header" style={styles.sectionTitle}>
                  {s.title}
                </ThemedText>
                <View style={styles.cells}>
                  {s.emoji.map((e) => (
                    <Pressable key={e} onPress={() => pick(e)} accessibilityRole="button" accessibilityLabel={e} style={[styles.cell, { width: cellWidth }]}>
                      <ThemedText style={styles.cellEmoji}>{e}</ThemedText>
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
          </ScrollView>
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one, marginTop: Spacing.one },
  chip: { borderRadius: Spacing.three, borderWidth: 1, paddingHorizontal: Spacing.two, paddingVertical: Spacing.half },
  quick: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-evenly', paddingHorizontal: Spacing.two, paddingBottom: Spacing.two },
  quickButton: { minWidth: 44, minHeight: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  quickEmoji: { fontSize: 26, lineHeight: 34 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)' },
  backdropDark: { backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: { maxHeight: '70%', borderTopLeftRadius: Spacing.three, borderTopRightRadius: Spacing.three, paddingTop: Spacing.three },
  pickerTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingHorizontal: Spacing.three, paddingBottom: Spacing.two },
  typed: { flex: 1, borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, fontSize: 16 },
  error: { color: '#D93025', paddingHorizontal: Spacing.three, paddingBottom: Spacing.two },
  grid: { paddingHorizontal: Spacing.two, paddingBottom: Spacing.three },
  section: { paddingTop: Spacing.two },
  sectionTitle: { paddingHorizontal: Spacing.one, paddingBottom: Spacing.one },
  cells: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { height: CELL, alignItems: 'center', justifyContent: 'center' },
  cellEmoji: { fontSize: 28, lineHeight: 36 },
});

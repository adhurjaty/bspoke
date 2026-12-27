import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput } from 'react-native';

import { KeyboardScrollView } from '@/components/keyboard-scroll-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { apiErrorMessage } from '@/lib/errors';
import { saveMyAlias, useMyAlias } from '@/lib/my-profile';
import { MAX_DISPLAY_NAME } from '@/lib/names';
import { useSession } from '@/lib/session';

/**
 * The "Display name" sheet (M8-D5): one name for all your groups, shown
 * instead of your handle. Empty clears it.
 */
export default function DisplayNameScreen() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const theme = useTheme();
  const current = useMyAlias(session) ?? '';
  const [name, setName] = useState<string | null>(null); // null: not edited yet
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = name ?? current;
  const changed = value.trim() !== current;

  const save = async (next: string) => {
    if (!session || busy) return;
    setBusy(true);
    setError(null);
    try {
      await saveMyAlias(session, next.replace(/\s+/g, ' ').trim());
      router.back();
    } catch (e) {
      setError(apiErrorMessage(e, 'save your name'));
      setBusy(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <KeyboardScrollView sheet contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.form}>
        <TextInput
          value={value}
          onChangeText={setName}
          onSubmitEditing={() => changed && save(value)}
          placeholder="Your name, e.g. Sam"
          placeholderTextColor={theme.textSecondary}
          maxLength={MAX_DISPLAY_NAME * 2}
          autoFocus
          autoCapitalize="words"
          autoComplete="name"
          textContentType="name"
          editable={!busy}
          returnKeyType="done"
          accessibilityLabel="Display name"
          style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
        />
        <ThemedText type="small" themeColor="textSecondary">
          Shown instead of your handle in all your groups. Members can still see your handle in the member list.
        </ThemedText>
        <Pressable
          onPress={() => save(value)}
          disabled={busy || !changed}
          accessibilityRole="button"
          style={({ pressed }) => [styles.button, { backgroundColor: theme.text, opacity: busy || !changed ? 0.4 : pressed ? 0.7 : 1 }]}>
          {busy ? (
            <ActivityIndicator color={theme.background} />
          ) : (
            <ThemedText type="smallBold" style={{ color: theme.background }}>
              Save
            </ThemedText>
          )}
        </Pressable>
        {current !== '' && (
          <Pressable onPress={() => save('')} disabled={busy} accessibilityRole="button" style={styles.clear}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              Use my handle instead
            </ThemedText>
          </Pressable>
        )}
        {error && <ThemedText type="small">{error}</ThemedText>}
      </KeyboardScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  form: { gap: Spacing.three, padding: Spacing.four },
  input: { borderRadius: Spacing.three, padding: Spacing.three, fontSize: 16 },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
  clear: { alignSelf: 'center', paddingVertical: Spacing.two },
});

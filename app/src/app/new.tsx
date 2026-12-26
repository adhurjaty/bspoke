import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput } from 'react-native';

import { KeyboardScrollView } from '@/components/keyboard-scroll-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { createGroup, newClientKey } from '@/lib/api';
import { openGroup } from '@/lib/nav';
import { offerPush } from '@/lib/push';
import { apiErrorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';

export default function NewGroupScreen() {
  const { state } = useSession();
  const theme = useTheme();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per group this screen creates: retrying after an error reuses it,
  // so the backend finishes the same group rather than making another.
  const [clientKey] = useState(newClientKey);

  const canSubmit = !busy && name.trim().length > 0;

  const submit = async () => {
    if (!canSubmit || state.status !== 'signedIn') return;
    setBusy(true);
    setError(null);
    try {
      const g = await createGroup(state.session, {
        name: name.trim(),
        description: description.trim() || undefined,
        clientKey,
      });
      router.back();
      openGroup(g);
      // Now the reason for notifications is obvious: ask (once).
      offerPush(state.session).catch(() => {});
    } catch (e) {
      setError(apiErrorMessage(e, 'create the group'));
      setBusy(false);
    }
  };

  const inputStyle = [styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }];
  return (
    <ThemedView style={styles.container}>
      {/* A ScrollView so iOS insets the form below the sheet's header. */}
      <KeyboardScrollView sheet contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.form}>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Group name"
          placeholderTextColor={theme.textSecondary}
          maxLength={64}
          autoFocus
          editable={!busy}
          returnKeyType="next"
          accessibilityLabel="Group name"
          style={inputStyle}
        />
        <TextInput
          value={description}
          onChangeText={setDescription}
          placeholder="Description (optional)"
          placeholderTextColor={theme.textSecondary}
          maxLength={300}
          multiline
          editable={!busy}
          accessibilityLabel="Description"
          style={[inputStyle, styles.multiline]}
        />
        <Pressable
          onPress={submit}
          disabled={!canSubmit}
          accessibilityRole="button"
          accessibilityLabel="Create group"
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: theme.text, opacity: !canSubmit ? 0.4 : pressed ? 0.7 : 1 },
          ]}>
          {busy ? (
            <ActivityIndicator color={theme.background} />
          ) : (
            <ThemedText type="smallBold" style={{ color: theme.background }}>
              Create group
            </ThemedText>
          )}
        </Pressable>
        {error && <ThemedText type="small">{error}</ThemedText>}
      </KeyboardScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  form: { gap: Spacing.three, padding: Spacing.four },
  input: { borderRadius: Spacing.three, padding: Spacing.three, fontSize: 16 },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
});

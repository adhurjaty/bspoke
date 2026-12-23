import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput } from 'react-native';

import { KeyboardScrollView } from '@/components/keyboard-scroll-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { createTopic } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';

/** The "Add topic" sheet: one field. Opens the new topic's chat when done. */
export default function AddTopicScreen() {
  const { space, groupName } = useLocalSearchParams<{ space: string; groupName?: string }>();
  const { state } = useSession();
  const theme = useTheme();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSubmit = !busy && name.trim().length > 0;

  const submit = async () => {
    if (!canSubmit || state.status !== 'signedIn') return;
    setBusy(true);
    setError(null);
    try {
      const topic = await createTopic(state.session, space, name.trim());
      router.dismiss();
      router.push({ pathname: '/groups/chat', params: { space, topic: topic.slug, topicName: topic.name, name: groupName } });
    } catch (e) {
      setError(apiErrorMessage(e, 'add the topic'));
      setBusy(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      {/* A ScrollView so iOS insets the form below the sheet's header. */}
      <KeyboardScrollView sheet contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.form}>
        <TextInput
          value={name}
          onChangeText={setName}
          onSubmitEditing={submit}
          placeholder="Topic name, e.g. Carpools"
          placeholderTextColor={theme.textSecondary}
          maxLength={64}
          autoFocus
          editable={!busy}
          returnKeyType="done"
          accessibilityLabel="Topic name"
          style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
        />
        <Pressable
          onPress={submit}
          disabled={!canSubmit}
          accessibilityRole="button"
          accessibilityLabel="Add topic"
          style={({ pressed }) => [styles.button, { backgroundColor: theme.text, opacity: !canSubmit ? 0.4 : pressed ? 0.7 : 1 }]}>
          {busy ? (
            <ActivityIndicator color={theme.background} />
          ) : (
            <ThemedText type="smallBold" style={{ color: theme.background }}>
              Add topic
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
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
});

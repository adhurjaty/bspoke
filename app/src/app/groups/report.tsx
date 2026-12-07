import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { createReport, type ReportReason } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';

const REASONS: { value: ReportReason; label: string }[] = [
  { value: 'spam', label: 'Spam' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'other', label: 'Something else' },
];

/** Report a message to the group's owner: a reason and an optional note. */
export default function ReportScreen() {
  const { space, message, author, text } = useLocalSearchParams<{ space: string; message: string; author?: string; text?: string }>();
  const { state } = useSession();
  const theme = useTheme();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!reason || busy || state.status !== 'signedIn') return;
    setBusy(true);
    setError(null);
    try {
      await createReport(state.session, { space, message, reason, note: note.trim() || undefined });
      router.back();
      Alert.alert('Reported', 'The group’s owner will see it. They can hide the message in bspoke or remove its author.');
    } catch (e) {
      setError(apiErrorMessage(e, 'send the report'));
      setBusy(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.container}>
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          {text ? (
            <View style={[styles.quote, { backgroundColor: theme.backgroundElement }]}>
              {author ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {author}
                </ThemedText>
              ) : null}
              <ThemedText numberOfLines={4}>{text}</ThemedText>
            </View>
          ) : null}
          <ThemedText type="smallBold">What’s wrong with it?</ThemedText>
          {REASONS.map((r) => (
            <Pressable
              key={r.value}
              onPress={() => setReason(r.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: reason === r.value }}
              style={[
                styles.option,
                { backgroundColor: theme.backgroundElement, borderColor: reason === r.value ? theme.text : 'transparent' },
              ]}>
              <ThemedText>{r.label}</ThemedText>
              {reason === r.value && <ThemedText type="smallBold">✓</ThemedText>}
            </Pressable>
          ))}
          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder="Add a note for the owner (optional)"
            placeholderTextColor={theme.textSecondary}
            maxLength={300}
            multiline
            editable={!busy}
            accessibilityLabel="Note"
            style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
          />
          <ThemedText type="small" themeColor="textSecondary">
            Only the group’s owner sees reports. If they take the message down, it’s hidden in bspoke for everyone; the author’s copy of it stays in their account.
          </ThemedText>
          {error && <ThemedText type="small">{error}</ThemedText>}
          <Pressable
            onPress={submit}
            disabled={!reason || busy}
            accessibilityRole="button"
            accessibilityLabel="Send report"
            style={[styles.button, { backgroundColor: theme.text, opacity: !reason || busy ? 0.4 : 1 }]}>
            {busy ? (
              <ActivityIndicator color={theme.background} />
            ) : (
              <ThemedText type="smallBold" style={{ color: theme.background }}>
                Send report
              </ThemedText>
            )}
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  form: { padding: Spacing.three, gap: Spacing.three },
  quote: { borderRadius: Spacing.three, padding: Spacing.three, gap: Spacing.half },
  option: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderRadius: Spacing.three, borderWidth: 2, padding: Spacing.three },
  input: { borderRadius: Spacing.three, padding: Spacing.three, minHeight: 80, fontSize: 16, textAlignVertical: 'top' },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
});

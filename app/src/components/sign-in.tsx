import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { UnsupportedHostError } from '@/lib/hosts';
import { useSession } from '@/lib/session';

/** Sign in with an existing atproto account over OAuth. Bluesky-hosted accounts are refused for now. */
export function SignIn() {
  const { signIn } = useSession();
  const theme = useTheme();
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const input = handle.trim().replace(/^@/, '');
    if (!input) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(input);
    } catch (e) {
      setError(signInError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.form}>
          <ThemedText type="title">bspoke</ThemedText>
          <ThemedText themeColor="textSecondary">Sign in with your atproto account.</ThemedText>
          <TextInput
            value={handle}
            onChangeText={setHandle}
            onSubmitEditing={submit}
            placeholder="alice.example.com"
            placeholderTextColor={theme.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="username"
            keyboardType="url"
            returnKeyType="go"
            editable={!busy}
            accessibilityLabel="Handle"
            style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
          />
          <Pressable
            onPress={submit}
            disabled={busy || !handle.trim()}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: theme.text, opacity: busy || !handle.trim() ? 0.4 : pressed ? 0.7 : 1 },
            ]}>
            {busy ? (
              <ActivityIndicator color={theme.background} />
            ) : (
              <ThemedText type="smallBold" style={{ color: theme.background }}>
                Sign in
              </ThemedText>
            )}
          </Pressable>
          {error && <ThemedText type="small">{error}</ThemedText>}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ThemedView>
  );
}

function signInError(e: unknown): string {
  if (e instanceof UnsupportedHostError) {
    return "Bluesky accounts can't join bspoke yet: Bluesky hasn't turned on the group features we need. Accounts on other atproto hosts work.";
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/cancel|dismiss/i.test(msg)) return 'Sign-in was cancelled.';
  if (/resolve|handle/i.test(msg)) return "Couldn't find that handle. Check the spelling.";
  return `Sign-in failed: ${msg}`;
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', justifyContent: 'center' },
  safeArea: { flex: 1, maxWidth: MaxContentWidth, paddingHorizontal: Spacing.four, justifyContent: 'center' },
  form: { gap: Spacing.three },
  input: { borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.three, fontSize: 16 },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
});

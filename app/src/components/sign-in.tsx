import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { SignInCancelled, SignInRefused } from '@/lib/google';
import { setPendingInvite, usePendingInvite } from '@/lib/invite';
import { useInvitePreview } from '@/lib/use-invite-preview';
import { UnsupportedHostError } from '@/lib/hosts';
import { useSession } from '@/lib/session';

/**
 * Sign in with Google (the backend creates an account on our PDS), or with an
 * existing atproto account over OAuth. Bluesky-hosted accounts are refused for now.
 */
export function SignIn() {
  const { signIn, signInWithGoogle } = useSession();
  const theme = useTheme();
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState<'google' | 'handle' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const invite = usePendingInvite();
  const preview = useInvitePreview(invite);

  const submit = async () => {
    const input = handle.trim().replace(/^@/, '');
    if (!input) return;
    await run('handle', () => signIn(input));
  };

  const google = () => run('google', signInWithGoogle);

  const run = async (kind: 'google' | 'handle', fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(signInError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.form}>
          <ThemedText type="title">bspoke</ThemedText>
          {invite && preview.status === 'ok' && (
            <ThemedText>
              Sign in to join <ThemedText type="smallBold">{preview.name}</ThemedText>.
            </ThemedText>
          )}
          {invite && preview.status === 'invalid' && (
            <Pressable onPress={() => setPendingInvite(null)} accessibilityRole="button">
              <ThemedText type="small" themeColor="textSecondary">
                That invite link is no longer valid: ask for a new one. (Dismiss)
              </ThemedText>
            </Pressable>
          )}
          <Pressable
            onPress={google}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel="Continue with Google"
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: theme.text, opacity: busy !== null ? 0.4 : pressed ? 0.7 : 1 },
            ]}>
            {busy === 'google' ? (
              <ActivityIndicator color={theme.background} />
            ) : (
              <ThemedText type="smallBold" style={{ color: theme.background }}>
                Continue with Google
              </ThemedText>
            )}
          </Pressable>
          <ThemedText themeColor="textSecondary" style={styles.divider}>
            or use an atproto account
          </ThemedText>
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
            editable={busy === null}
            accessibilityLabel="Handle"
            style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
          />
          <Pressable
            onPress={submit}
            disabled={busy !== null || !handle.trim()}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.button,
              styles.secondary,
              { borderColor: theme.text, opacity: busy !== null || !handle.trim() ? 0.4 : pressed ? 0.7 : 1 },
            ]}>
            {busy === 'handle' ? (
              <ActivityIndicator color={theme.text} />
            ) : (
              <ThemedText type="smallBold">Sign in with handle</ThemedText>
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
  if (e instanceof SignInCancelled) return 'Sign-in was cancelled.';
  if (e instanceof SignInRefused) return e.message;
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
  secondary: { borderWidth: 1 },
  divider: { textAlign: 'center' },
});

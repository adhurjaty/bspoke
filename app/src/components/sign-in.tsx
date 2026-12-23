import { Roboto_500Medium, useFonts } from '@expo-google-fonts/roboto';
import * as AppleAuthentication from 'expo-apple-authentication';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { KeyboardScrollView } from '@/components/keyboard-scroll-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { appleAvailable } from '@/lib/apple';
import { SignInCancelled, SignInRefused } from '@/lib/provider-sign-in';
import { setPendingInvite, usePendingInvite } from '@/lib/invite';
import { useInvitePreview } from '@/lib/use-invite-preview';
import { UnsupportedHostError } from '@/lib/hosts';
import { useSession } from '@/lib/session';

/**
 * Sign in with Apple (iOS) or Google (the backend creates an account on our
 * PDS), or with an existing atproto account over OAuth. Bluesky-hosted
 * accounts are refused for now.
 */
export function SignIn() {
  const { signIn, signInWithGoogle, signInWithApple } = useSession();
  const theme = useTheme();
  const scheme = useColorScheme();
  const [roboto] = useFonts({ Roboto_500Medium });
  const g = scheme === 'dark' ? GOOGLE.dark : GOOGLE.light;
  const [apple, setApple] = useState(false);
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState<'apple' | 'google' | 'handle' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const invite = usePendingInvite();
  const preview = useInvitePreview(invite);

  const submit = async () => {
    const input = handle.trim().replace(/^@/, '');
    if (!input) return;
    await run('handle', () => signIn(input));
  };

  useEffect(() => {
    appleAvailable().then(setApple);
  }, []);

  const google = () => run('google', signInWithGoogle);

  const run = async (kind: 'apple' | 'google' | 'handle', fn: () => Promise<void>) => {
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
        <KeyboardScrollView contentContainerStyle={styles.form}>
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
          {apple &&
            (busy === 'apple' ? (
              <ActivityIndicator style={styles.appleButton} />
            ) : (
              // Apple's own button, as its guidelines require.
              <AppleAuthentication.AppleAuthenticationButton
                buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
                buttonStyle={
                  scheme === 'dark'
                    ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
                    : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK
                }
                cornerRadius={Spacing.three}
                onPress={() => busy === null && run('apple', signInWithApple)}
                style={[styles.appleButton, busy !== null && { opacity: 0.4 }]}
              />
            ))}
          {/* Google's sign-in button branding: the G logo, its colours, Roboto Medium. */}
          <Pressable
            onPress={google}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel="Continue with Google"
            style={({ pressed }) => [
              styles.googleButton,
              { backgroundColor: g.fill, borderColor: g.stroke, opacity: busy !== null ? 0.4 : pressed ? 0.7 : 1 },
            ]}>
            {busy === 'google' ? (
              <ActivityIndicator color={g.text} />
            ) : (
              <>
                <Image source={require('@/assets/images/google-g.png')} style={styles.googleLogo} />
                {/* Next to Apple's button, which keeps its size, so this barely grows. */}
                <ThemedText
                  maxFontSizeMultiplier={1.3}
                  style={[styles.googleText, { color: g.text }, roboto && { fontFamily: 'Roboto_500Medium' }]}>
                  Continue with Google
                </ThemedText>
              </>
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
        </KeyboardScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

// From Google's branding guidelines for its sign-in button.
const GOOGLE = {
  light: { fill: '#FFFFFF', stroke: '#747775', text: '#1F1F1F' },
  dark: { fill: '#131314', stroke: '#8E918F', text: '#E3E3E3' },
};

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
  form: { flexGrow: 1, justifyContent: 'center', gap: Spacing.three },
  input: { borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.three, fontSize: 16 },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
  secondary: { borderWidth: 1 },
  appleButton: { height: 48 },
  googleButton: {
    height: 48,
    borderRadius: Spacing.three,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  googleLogo: { width: 20, height: 20 },
  googleText: { fontSize: 16, lineHeight: 20, fontWeight: '500' },
  divider: { textAlign: 'center' },
});

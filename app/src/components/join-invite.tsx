import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { joinGroup } from '@/lib/api';
import { offerPush } from '@/lib/push';
import { apiErrorMessage } from '@/lib/errors';
import { setPendingInvite } from '@/lib/invite';
import { useSession } from '@/lib/session';
import { useInvitePreview } from '@/lib/use-invite-preview';

/**
 * "Join <group>", shown over the app once the person is signed in with an
 * invite pending. Joining (or declining) clears the invite.
 */
export function JoinInvite({ code }: { code: string }) {
  const { state } = useSession();
  const theme = useTheme();
  const preview = useInvitePreview(code);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const join = async () => {
    if (state.status !== 'signedIn') return;
    setBusy(true);
    setError(null);
    try {
      const group = await joinGroup(state.session, code);
      setPendingInvite(null);
      router.push({ pathname: '/groups/[space]', params: { space: group.space } });
      offerPush(state.session).catch(() => {});
    } catch (e) {
      setError(apiErrorMessage(e, 'join the group'));
      setBusy(false);
    }
  };
  const dismiss = () => setPendingInvite(null);

  return (
    <ThemedView style={[StyleSheet.absoluteFill, styles.container]}>
      <SafeAreaView style={styles.safeArea}>
        {preview.status === 'loading' ? (
          <ActivityIndicator />
        ) : preview.status === 'ok' ? (
          <>
            <ThemedText themeColor="textSecondary">{"You're invited to join"}</ThemedText>
            <ThemedText type="title">{preview.name}</ThemedText>
            <Pressable
              onPress={join}
              disabled={busy}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.button,
                { backgroundColor: theme.text, opacity: busy ? 0.4 : pressed ? 0.7 : 1 },
              ]}>
              {busy ? (
                <ActivityIndicator color={theme.background} />
              ) : (
                <ThemedText type="smallBold" style={{ color: theme.background }}>
                  Join group
                </ThemedText>
              )}
            </Pressable>
            {error && <ThemedText type="small">{error}</ThemedText>}
            <Pressable onPress={dismiss} disabled={busy} accessibilityRole="button" style={styles.link}>
              <ThemedText type="small" themeColor="textSecondary">
                Not now
              </ThemedText>
            </Pressable>
          </>
        ) : (
          <>
            <ThemedText type="subtitle">
              {preview.status === 'invalid' ? 'This invite link is no longer valid' : "Couldn't load this invite"}
            </ThemedText>
            <ThemedText themeColor="textSecondary">
              {preview.status === 'invalid'
                ? 'Ask the person who sent it for a new one.'
                : 'Check your connection, then open the link again.'}
            </ThemedText>
            <Pressable
              onPress={dismiss}
              accessibilityRole="button"
              style={[styles.button, styles.secondary, { borderColor: theme.text }]}>
              <ThemedText type="smallBold">OK</ThemedText>
            </Pressable>
          </>
        )}
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flexDirection: 'row', justifyContent: 'center' },
  safeArea: { flex: 1, maxWidth: MaxContentWidth, paddingHorizontal: Spacing.four, justifyContent: 'center', gap: Spacing.three },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
  secondary: { borderWidth: 1 },
  link: { alignItems: 'center', paddingVertical: Spacing.two },
});

import { useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { appleAuthorizationCode, appleAvailable } from '@/lib/apple';
import { apiErrorMessage } from '@/lib/errors';
import { SignInCancelled } from '@/lib/provider-sign-in';
import { useSession } from '@/lib/session';

const CONFIRM_WORD = 'delete';

/**
 * Deleting the account (M5-D4): one screen saying what goes, then typing
 * "delete", or for an Apple account the Apple sheet, whose code lets the
 * backend revoke bspoke's access. Nothing here may block the deletion: a
 * cancelled or failed Apple sheet still lets the user go ahead.
 */
export function DeleteAccount({ onClose }: { onClose: () => void }) {
  const { state, deleteAccount } = useSession();
  const theme = useTheme();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (state.status !== 'signedIn') return null;
  const { kind } = state;
  const ours = kind !== 'oauth';
  const confirmed = kind === 'apple' || typed.trim().toLowerCase() === CONFIRM_WORD;

  const run = async (appleCode?: string) => {
    setBusy(true);
    setError(null);
    try {
      const { appleRevoked } = await deleteAccount(appleCode);
      // Signed out by now: this screen is gone, so the outcome is an alert.
      if (kind === 'apple' && !appleRevoked) {
        Alert.alert(
          'Account deleted',
          'bspoke couldn’t remove itself from your Apple Account. To finish, open Settings → your name → Sign-In & Security → Sign in with Apple, choose bspoke and tap Stop Using.',
        );
      } else {
        Alert.alert('Account deleted', 'Your bspoke account is gone.');
      }
    } catch (e) {
      setError(apiErrorMessage(e, 'delete your account'));
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!confirmed || busy) return;
    if (kind !== 'apple' || !(await appleAvailable())) {
      await run();
      return;
    }
    let code: string;
    try {
      code = await appleAuthorizationCode();
    } catch (e) {
      Alert.alert(
        e instanceof SignInCancelled ? 'Delete without Apple?' : 'Apple didn’t respond',
        'Your account can still be deleted. You’d then remove bspoke yourself in Settings → your name → Sign-In & Security → Sign in with Apple.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete account', style: 'destructive', onPress: () => run() },
        ],
      );
      return;
    }
    await run(code);
  };

  const points = [
    ours
      ? 'Your account and every message you’ve sent. They disappear for everyone in your groups.'
      : 'Your place in every group. Your account and your messages stay on your own server, which you control.',
    'Groups you own pass to the member who joined first. A group with nobody else in it is deleted.',
    'Your notifications, blocks and reports.',
  ];

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={busy ? () => {} : onClose}>
      <ThemedView style={styles.flex}>
        <SafeAreaView style={styles.flex} edges={Platform.OS === 'ios' ? ['bottom'] : ['top', 'bottom']}>
          <View style={styles.header}>
            <Pressable onPress={onClose} disabled={busy} accessibilityRole="button" hitSlop={Spacing.two}>
              <ThemedText type="linkPrimary">Cancel</ThemedText>
            </Pressable>
          </View>
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
            <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
              <ThemedText type="subtitle">Delete your account?</ThemedText>
              <ThemedText themeColor="textSecondary">This happens right away and can’t be undone. What goes:</ThemedText>
              {points.map((p) => (
                <View key={p} style={styles.point}>
                  <ThemedText themeColor="textSecondary">•</ThemedText>
                  <ThemedText style={styles.flex}>{p}</ThemedText>
                </View>
              ))}
              {kind === 'apple' ? (
                <ThemedText type="small" themeColor="textSecondary">
                  Apple will ask you to confirm. That also removes bspoke from your Apple Account.
                </ThemedText>
              ) : (
                <TextInput
                  value={typed}
                  onChangeText={setTyped}
                  placeholder={`Type “${CONFIRM_WORD}” to confirm`}
                  placeholderTextColor={theme.textSecondary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  returnKeyType="done"
                  onSubmitEditing={submit}
                  accessibilityLabel={`Type ${CONFIRM_WORD} to confirm`}
                  style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
                />
              )}
              {error && <ThemedText type="small">{error}</ThemedText>}
              <Pressable
                onPress={submit}
                disabled={!confirmed || busy}
                accessibilityRole="button"
                accessibilityLabel="Delete account"
                style={[styles.button, { opacity: !confirmed || busy ? 0.4 : 1 }]}>
                {busy ? <ActivityIndicator color="#fff" /> : <ThemedText type="smallBold" style={styles.buttonText}>Delete account</ThemedText>}
              </Pressable>
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </ThemedView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', paddingHorizontal: Spacing.three, paddingVertical: Spacing.three },
  form: { padding: Spacing.three, gap: Spacing.three },
  point: { flexDirection: 'row', gap: Spacing.two },
  input: { borderRadius: Spacing.three, padding: Spacing.three, fontSize: 16 },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center', backgroundColor: '#d70015' },
  buttonText: { color: '#fff' },
});

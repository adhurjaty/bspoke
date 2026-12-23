import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { KeyboardScrollView } from '@/components/keyboard-scroll-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getHandle, handleProblem, splitHandle, updateHandle } from '@/lib/handle';
import { useSession } from '@/lib/session';

/**
 * Pick the handle for a Google account: shown after the sign-in that created
 * the account (prefilled with the suggested handle), and from "Change handle".
 */
export function ChooseHandle() {
  const { state, finishHandle } = useSession();
  const theme = useTheme();
  const session = state.status === 'signedIn' ? state.session : null;
  const firstTime = state.status === 'signedIn' && state.handle === 'choose';
  const [current, setCurrent] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    getHandle(session).then(
      (h) => {
        setCurrent(h);
        setName(splitHandle(h)[0]);
      },
      () => setError("Couldn't load your handle. Check your connection."),
    );
  }, [session]);

  if (!session || current === null) {
    return (
      <ThemedView style={styles.container}>
        {error ? <ThemedText type="small">{error}</ThemedText> : <ActivityIndicator />}
      </ThemedView>
    );
  }

  const [currentName, domain] = splitHandle(current);
  const problem = handleProblem(name);
  const unchanged = name === currentName;

  const save = async () => {
    if (problem) return;
    if (unchanged) return finishHandle();
    setBusy(true);
    setError(null);
    try {
      await updateHandle(session, `${name}.${domain}`);
      finishHandle();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <KeyboardScrollView contentContainerStyle={styles.form}>
          <ThemedText type="subtitle">{firstTime ? 'Choose your handle' : 'Change your handle'}</ThemedText>
          <ThemedText themeColor="textSecondary">
            {firstTime
              ? "It's how friends find and mention you. You can keep this one or pick another."
              : 'Friends will see the new handle everywhere.'}
          </ThemedText>
          <View style={[styles.field, { backgroundColor: theme.backgroundElement }]}>
            <TextInput
              value={name}
              onChangeText={(t) => {
                setName(t.toLowerCase().replace(/\s/g, ''));
                setError(null);
              }}
              onSubmitEditing={save}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              maxLength={18}
              editable={!busy}
              returnKeyType="done"
              accessibilityLabel="Handle"
              style={[styles.input, { color: theme.text }]}
            />
            <ThemedText themeColor="textSecondary" maxFontSizeMultiplier={2} style={styles.domain}>
              .{domain}
            </ThemedText>
          </View>
          {name.length > 0 && problem ? (
            <ThemedText type="small" themeColor="textSecondary">
              {problem}
            </ThemedText>
          ) : null}
          <Pressable
            onPress={save}
            disabled={busy || !!problem}
            accessibilityRole="button"
            accessibilityLabel={unchanged ? `Keep ${current}` : 'Save handle'}
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: theme.text, opacity: busy || problem ? 0.4 : pressed ? 0.7 : 1 },
            ]}>
            {busy ? (
              <ActivityIndicator color={theme.background} />
            ) : (
              <ThemedText type="smallBold" style={[styles.buttonText, { color: theme.background }]}>
                {unchanged ? (firstTime ? `Keep @${current}` : 'Done') : `Use @${name}.${domain}`}
              </ThemedText>
            )}
          </Pressable>
          {!firstTime && !busy ? (
            <Pressable onPress={finishHandle} accessibilityRole="button" style={styles.cancel}>
              <ThemedText type="small" themeColor="textSecondary">
                Cancel
              </ThemedText>
            </Pressable>
          ) : null}
          {error && <ThemedText type="small">{error}</ThemedText>}
        </KeyboardScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center' },
  safeArea: { flex: 1, maxWidth: MaxContentWidth, paddingHorizontal: Spacing.four },
  // Full height, so the keyboard's padding lifts the form clear of it. A
  // form-sized view re-centred in the screen only rose about half as far.
  form: { flexGrow: 1, justifyContent: 'center', gap: Spacing.three },
  // Wraps, so at large text sizes the domain moves under the name instead of
  // squeezing the field to nothing.
  field: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    borderRadius: Spacing.three,
    paddingHorizontal: Spacing.three,
  },
  input: { flexGrow: 1, minWidth: '50%', paddingVertical: Spacing.three, fontSize: 16 },
  domain: { paddingBottom: Spacing.one },
  button: { borderRadius: Spacing.three, padding: Spacing.three, alignItems: 'center' },
  buttonText: { textAlign: 'center' },
  cancel: { alignItems: 'center', paddingVertical: Spacing.two },
});

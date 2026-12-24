import { Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useSession } from '@/lib/session';
import { TERMS_URL } from '@/lib/terms';

const RULES = [
  'No harassment, threats, hate, sexual content involving minors, spam or anything illegal. There’s no tolerance for objectionable content or abusive people.',
  'Long-press a message to report it or to block its author.',
  'bspoke reviews every report within 24 hours, removes messages that break the rules and removes the people who post them.',
];

/** Agreeing to the terms, once per account, before anything else. */
export function AcceptTerms({ onAccept }: { onAccept: () => void }) {
  const { signOut } = useSession();
  const theme = useTheme();
  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ScrollView contentContainerStyle={styles.content}>
          <ThemedText type="subtitle">Before you start</ThemedText>
          <ThemedText themeColor="textSecondary">bspoke is for chatting with friends. To use it, you agree to the terms, including:</ThemedText>
          {RULES.map((r) => (
            <View key={r} style={styles.rule}>
              <ThemedText>•</ThemedText>
              <ThemedText style={styles.flex}>{r}</ThemedText>
            </View>
          ))}
          <Pressable onPress={() => Linking.openURL(TERMS_URL)} accessibilityRole="link" style={styles.link}>
            <ThemedText type="linkPrimary">Read the terms</ThemedText>
          </Pressable>
          <Pressable
            onPress={onAccept}
            accessibilityRole="button"
            style={({ pressed }) => [styles.button, { backgroundColor: theme.text, opacity: pressed ? 0.7 : 1 }]}>
            <ThemedText type="smallBold" style={[styles.buttonText, { color: theme.background }]}>
              I agree
            </ThemedText>
          </Pressable>
          <Pressable onPress={signOut} accessibilityRole="button" style={styles.cancel}>
            <ThemedText type="small" themeColor="textSecondary">
              Sign out
            </ThemedText>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', justifyContent: 'center' },
  safeArea: { flex: 1, maxWidth: MaxContentWidth, paddingHorizontal: Spacing.four },
  content: { flexGrow: 1, justifyContent: 'center', gap: Spacing.three, paddingVertical: Spacing.four },
  rule: { flexDirection: 'row', gap: Spacing.two },
  flex: { flex: 1 },
  link: { alignSelf: 'flex-start', paddingVertical: Spacing.one },
  button: { borderRadius: Spacing.three, padding: Spacing.three, alignItems: 'center' },
  buttonText: { textAlign: 'center' },
  cancel: { alignItems: 'center', paddingVertical: Spacing.two },
});

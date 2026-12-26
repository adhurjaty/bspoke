import { ScrollView, StyleSheet } from 'react-native';

import { Account } from '@/components/account';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/lib/session';

/** Your settings: the Account panel as a page (T7 finishes it). */
export default function Settings() {
  const { state } = useSession();
  return (
    <ThemedView style={styles.container}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        {state.status === 'signedIn' && <Account session={state.session} />}
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: Spacing.three, gap: Spacing.two },
});

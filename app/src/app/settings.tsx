import { ScrollView, StyleSheet } from 'react-native';

import { Account } from '@/components/account';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/lib/session';

/** Your settings, opened from your name at the top right. */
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
  content: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three + Spacing.one,
    gap: Spacing.three + Spacing.half,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
});

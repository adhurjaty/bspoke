import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { HintRow } from '@/components/hint-row';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import type { AppSession } from '@/lib/app-session';
import { getHandle } from '@/lib/handle';
import { useSession } from '@/lib/session';

/** The signed-in account, read from the user's PDS. */
export function Account({ session }: { session: AppSession }) {
  const { state, signOut, editHandle } = useSession();
  const [handle, setHandle] = useState<string | null>(null);
  const canEditHandle = state.status === 'signedIn' && state.canEditHandle;

  useEffect(() => {
    let live = true;
    getHandle(session).then(
      (h) => live && setHandle(h),
      () => live && setHandle('(unavailable)'),
    );
    return () => {
      live = false;
    };
  }, [session]);

  return (
    <>
      <HintRow title="Signed in as" hint={<ThemedText type="code">{handle ?? '…'}</ThemedText>} />
      <HintRow title="DID" hint={<ThemedText type="code">{session.did}</ThemedText>} />
      <View style={styles.actions}>
        {canEditHandle ? (
          <Pressable onPress={editHandle} accessibilityRole="button" style={styles.action}>
            <ThemedText type="linkPrimary">Change handle</ThemedText>
          </Pressable>
        ) : null}
        <Pressable onPress={signOut} accessibilityRole="button" style={styles.action}>
          <ThemedText type="linkPrimary">Sign out</ThemedText>
        </Pressable>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', gap: Spacing.four },
  action: { paddingVertical: Spacing.one },
});

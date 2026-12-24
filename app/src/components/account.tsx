import { useEffect, useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, View } from 'react-native';

import { DeleteAccount } from '@/components/delete-account';
import { HintRow } from '@/components/hint-row';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { getBlocks, unblockAccount, type BlockView } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { apiErrorMessage } from '@/lib/errors';
import { getHandle } from '@/lib/handle';
import { setPushEnabled, usePushState, type PushState } from '@/lib/push';
import { useSession } from '@/lib/session';
import { PRIVACY_URL, TERMS_URL } from '@/lib/terms';

const PUSH_LABEL: Record<PushState, string> = {
  on: 'On',
  off: 'Off',
  denied: 'Off in system settings',
  unavailable: 'Unavailable on this device',
};

/** The signed-in account, read from the user's PDS. */
export function Account({ session }: { session: AppSession }) {
  const { state, signOut, editHandle } = useSession();
  const [handle, setHandle] = useState<string | null>(null);
  const canEditHandle = state.status === 'signedIn' && state.canEditHandle;
  const [push, setPush] = usePushState();
  const [pushBusy, setPushBusy] = useState(false);
  const [blocks, setBlocks] = useState<BlockView[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let live = true;
    getHandle(session).then(
      (h) => live && setHandle(h),
      () => live && setHandle('(unavailable)'),
    );
    getBlocks(session).then(
      (r) => live && setBlocks(r.blocks),
      () => live && setBlocks([]),
    );
    return () => {
      live = false;
    };
  }, [session]);

  // Pushes for this device. Off in system settings can only be undone there.
  const togglePush = async () => {
    if (push === 'denied') {
      Linking.openSettings();
      return;
    }
    setPushBusy(true);
    try {
      setPush(await setPushEnabled(session, push !== 'on'));
    } catch (e) {
      Alert.alert('Couldn’t change notifications', apiErrorMessage(e, 'change notifications'));
    } finally {
      setPushBusy(false);
    }
  };

  const unblock = (b: BlockView) =>
    Alert.alert(`Unblock ${who(b)}?`, 'You’ll see their messages again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Unblock',
        onPress: async () => {
          try {
            await unblockAccount(session, b.subject.did);
            setBlocks((bs) => bs?.filter((x) => x.subject.did !== b.subject.did) ?? null);
          } catch (e) {
            Alert.alert('Couldn’t unblock', apiErrorMessage(e, 'unblock'));
          }
        },
      },
    ]);

  return (
    <>
      <HintRow title="Signed in as" hint={<ThemedText type="code">{handle ?? '…'}</ThemedText>} />
      <HintRow title="DID" hint={<ThemedText type="code">{session.did}</ThemedText>} />
      <View style={styles.row}>
        <ThemedText type="small">Notifications on this phone</ThemedText>
        <Pressable
          onPress={togglePush}
          disabled={push === null || push === 'unavailable' || pushBusy}
          accessibilityRole="switch"
          accessibilityState={{ checked: push === 'on' }}
          hitSlop={Spacing.two}>
          <ThemedText type="linkPrimary">{push ? PUSH_LABEL[push] : '…'}</ThemedText>
        </Pressable>
      </View>
      {blocks && blocks.length > 0 && (
        <View style={styles.blocks}>
          <ThemedText type="small">Blocked</ThemedText>
          {blocks.map((b) => (
            <View key={b.subject.did} style={styles.row}>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.flex}>
                {who(b)}
              </ThemedText>
              <Pressable onPress={() => unblock(b)} accessibilityRole="button" accessibilityLabel={`Unblock ${who(b)}`} hitSlop={Spacing.two}>
                <ThemedText type="linkPrimary">Unblock</ThemedText>
              </Pressable>
            </View>
          ))}
        </View>
      )}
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
      <View style={styles.actions}>
        <Pressable onPress={() => Linking.openURL(TERMS_URL)} accessibilityRole="link" style={styles.action}>
          <ThemedText type="small" themeColor="textSecondary">
            Terms
          </ThemedText>
        </Pressable>
        <Pressable onPress={() => Linking.openURL(PRIVACY_URL)} accessibilityRole="link" style={styles.action}>
          <ThemedText type="small" themeColor="textSecondary">
            Privacy
          </ThemedText>
        </Pressable>
        <Pressable onPress={() => setDeleting(true)} accessibilityRole="button" style={styles.action}>
          <ThemedText type="small" themeColor="textSecondary">
            Delete account
          </ThemedText>
        </Pressable>
      </View>
      {deleting && <DeleteAccount onClose={() => setDeleting(false)} />}
    </>
  );
}

function who(b: BlockView): string {
  return b.subject.handle ? `@${b.subject.handle}` : b.subject.did;
}

const styles = StyleSheet.create({
  // Wraps, so the toggle moves under its label at large text sizes.
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
  blocks: { gap: Spacing.one },
  flex: { flex: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.four },
  action: { paddingVertical: Spacing.one },
});

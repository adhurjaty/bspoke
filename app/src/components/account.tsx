import Constants from 'expo-constants';
import { router, useFocusEffect } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { DeleteAccount } from '@/components/delete-account';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getBlocks } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { apiErrorMessage } from '@/lib/errors';
import { getHandle } from '@/lib/handle';
import { useMyAlias } from '@/lib/my-profile';
import { setPushEnabled, usePushState, type PushState } from '@/lib/push';
import { useSession } from '@/lib/session';
import { PRIVACY_URL, TERMS_URL } from '@/lib/terms';

const PUSH_LABEL: Record<PushState, string> = {
  on: 'On',
  off: 'Off',
  denied: 'Off in system settings',
  unavailable: 'Unavailable on this device',
};

/**
 * Your settings, as in the mockups: who you are, notifications and blocked
 * people, the terms and privacy policy, then signing out and deleting the
 * account.
 */
export function Account({ session }: { session: AppSession }) {
  const { state, signOut, editHandle } = useSession();
  const theme = useTheme();
  const [handle, setHandle] = useState<string | null>(null);
  const alias = useMyAlias(session);
  const canEditHandle = state.status === 'signedIn' && state.canEditHandle;
  const [push, setPush] = usePushState();
  const [pushBusy, setPushBusy] = useState(false);
  const [blocked, setBlocked] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [fullDid, setFullDid] = useState(false);
  // At large text sizes the notifications value goes under its label:
  // "Notifications" alone is wider than what's left beside "Off".
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale >= 1.6;

  useEffect(() => {
    let live = true;
    getHandle(session).then(
      (h) => live && setHandle(h),
      () => live && setHandle(null),
    );
    return () => {
      live = false;
    };
  }, [session]);

  // Counted again on coming back from Blocked people, after an unblock.
  useFocusEffect(
    useCallback(() => {
      let live = true;
      getBlocks(session).then(
        (r) => live && setBlocked(r.blocks.length),
        () => {}, // the row works without a count
      );
      return () => {
        live = false;
      };
    }, [session]),
  );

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

  const card = [styles.card, { backgroundColor: theme.backgroundElement }];
  const divider = { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.backgroundSelected };
  const chevron = (
    <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right' }} size={16} tintColor={theme.textSecondary} />
  );
  const version = Constants.expoConfig?.version;

  return (
    <>
      <View style={styles.who}>
        <Avatar id={session.did} name={alias || handle || session.did} size="profile" kind="person" />
        {alias ? (
          <ThemedText type="subtitle" style={styles.handle} maxFontSizeMultiplier={1.6}>
            {alias}
          </ThemedText>
        ) : null}
        <ThemedText
          type={alias ? 'small' : 'smallBold'}
          themeColor={alias ? 'textSecondary' : undefined}
          style={styles.handle}
          maxFontSizeMultiplier={1.6}
          selectable>
          {handle ? `@${handle}` : '…'}
        </ThemedText>
        {canEditHandle && (
          <Pressable onPress={editHandle} accessibilityRole="button" style={styles.link}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              Change handle
            </ThemedText>
          </Pressable>
        )}
      </View>

      <View style={card}>
        <Pressable
          onPress={() => router.push('/display-name')}
          accessibilityRole="button"
          accessibilityLabel={`Display name, ${alias || 'not set'}`}
          style={[styles.line, stacked && styles.stacked]}>
          <ThemedText style={!stacked && styles.grow}>Display name</ThemedText>
          <ThemedText themeColor="textSecondary" numberOfLines={1} style={styles.value}>
            {alias === undefined ? '…' : alias || 'Not set'}
          </ThemedText>
          {chevron}
        </Pressable>
      </View>

      <View style={card}>
        <Pressable
          onPress={togglePush}
          disabled={push === null || push === 'unavailable' || pushBusy}
          accessibilityRole="switch"
          accessibilityState={{ checked: push === 'on' }}
          style={[styles.line, stacked && styles.stacked]}>
          <ThemedText style={!stacked && styles.grow}>Notifications on this phone</ThemedText>
          <ThemedText style={{ color: push === 'unavailable' ? theme.textSecondary : theme.accent }}>
            {push ? PUSH_LABEL[push] : '…'}
          </ThemedText>
        </Pressable>
        <Pressable
          onPress={() => router.push('/blocked')}
          accessibilityRole="button"
          accessibilityLabel={`Blocked people${blocked ? `, ${blocked}` : ''}`}
          style={[styles.line, divider]}>
          <ThemedText style={styles.grow}>Blocked people</ThemedText>
          {blocked ? <ThemedText themeColor="textSecondary">{blocked}</ThemedText> : null}
          {chevron}
        </Pressable>
      </View>

      <View style={card}>
        <Pressable onPress={() => Linking.openURL(TERMS_URL)} accessibilityRole="link" style={styles.line}>
          <ThemedText style={styles.grow}>Terms</ThemedText>
          {chevron}
        </Pressable>
        <Pressable onPress={() => Linking.openURL(PRIVACY_URL)} accessibilityRole="link" style={[styles.line, divider]}>
          <ThemedText style={styles.grow}>Privacy</ThemedText>
          {chevron}
        </Pressable>
      </View>

      <View style={card}>
        <Pressable onPress={signOut} accessibilityRole="button" style={styles.line}>
          <ThemedText style={{ color: theme.accent }}>Sign out</ThemedText>
        </Pressable>
        <Pressable onPress={() => setDeleting(true)} accessibilityRole="button" style={[styles.line, divider]}>
          <ThemedText style={{ color: theme.danger }}>Delete account</ThemedText>
        </Pressable>
      </View>

      {/* Tap for the whole DID, which support may ask for. */}
      <Pressable
        onPress={() => setFullDid((f) => !f)}
        accessibilityRole="button"
        accessibilityLabel={`Your DID, ${session.did}${version ? `. bspoke ${version}` : ''}`}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.footer} selectable={fullDid}>
          {fullDid ? session.did : shortDid(session.did)}
          {version ? ` · bspoke ${version}` : ''}
        </ThemedText>
      </Pressable>

      {deleting && <DeleteAccount onClose={() => setDeleting(false)} />}
    </>
  );
}

// "did:plc:w6ul…xmlbr"
function shortDid(did: string): string {
  return did.length > 22 ? `${did.slice(0, 12)}…${did.slice(-5)}` : did;
}

const styles = StyleSheet.create({
  who: { alignItems: 'center', gap: Spacing.two, paddingTop: Spacing.one, paddingBottom: Spacing.one + Spacing.half },
  handle: { fontSize: 19, lineHeight: 26, textAlign: 'center' },
  link: { minHeight: 44, justifyContent: 'center' },
  card: { borderRadius: 14, paddingHorizontal: Spacing.three },
  // Wraps, so a long value moves under its label at large text sizes.
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: Spacing.three - Spacing.one, rowGap: Spacing.half, minHeight: 50, paddingVertical: Spacing.two },
  value: { flexShrink: 1, maxWidth: '55%' },
  grow: { flexGrow: 1, flexShrink: 1 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  footer: { textAlign: 'center', fontSize: 12 },
});

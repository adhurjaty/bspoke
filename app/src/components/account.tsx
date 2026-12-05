import type { OAuthSession } from '@atproto/oauth-client-expo';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { HintRow } from '@/components/hint-row';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/lib/session';

/** The signed-in account, read from the user's PDS with the OAuth session. */
export function Account({ session }: { session: OAuthSession }) {
  const { signOut } = useSession();
  const [handle, setHandle] = useState<string | null>(null);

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
      <Pressable onPress={signOut} accessibilityRole="button" style={styles.signOut}>
        <ThemedText type="linkPrimary">Sign out</ThemedText>
      </Pressable>
    </>
  );
}

async function getHandle(session: OAuthSession): Promise<string> {
  const res = await session.fetchHandler('/xrpc/com.atproto.server.getSession');
  if (!res.ok) throw new Error(`getSession: ${res.status}`);
  const body: { handle: string } = await res.json();
  return body.handle;
}

const styles = StyleSheet.create({
  signOut: { alignSelf: 'flex-start', paddingVertical: Spacing.one },
});

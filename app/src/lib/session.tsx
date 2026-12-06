import type { OAuthSession } from '@atproto/oauth-client-expo';
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createMMKV } from 'react-native-mmkv';

import { assertSupportedHost, isBlueskyHost, UnsupportedHostError } from '@/lib/hosts';
import { oauthClient, onSessionDeleted } from '@/lib/oauth';

// The OAuth client stores sessions per DID; this remembers which one is current.
const store = createMMKV({ id: 'bspoke.session' });
const CURRENT_DID = 'currentDid';

type State =
  | { status: 'restoring' }
  | { status: 'signedOut' }
  | { status: 'signedIn'; session: OAuthSession };

type SessionContext = {
  state: State;
  signIn: (handle: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const Context = createContext<SessionContext | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>(() =>
    store.getString(CURRENT_DID) ? { status: 'restoring' } : { status: 'signedOut' },
  );

  useEffect(() => {
    const did = store.getString(CURRENT_DID);
    if (!did) return;
    oauthClient.restore(did).then(
      (session) => setState({ status: 'signedIn', session }),
      () => {
        store.remove(CURRENT_DID);
        setState({ status: 'signedOut' });
      },
    );
  }, []);

  useEffect(
    () =>
      onSessionDeleted((did) => {
        if (store.getString(CURRENT_DID) !== did) return;
        store.remove(CURRENT_DID);
        setState({ status: 'signedOut' });
      }),
    [],
  );

  const signIn = useCallback(async (handle: string) => {
    await assertSupportedHost(handle);
    const session = await oauthClient.signIn(handle);
    if (isBlueskyHost(session.serverMetadata.issuer)) {
      // Backstop for accounts the lookup above missed.
      await session.signOut().catch(() => {});
      throw new UnsupportedHostError();
    }
    store.set(CURRENT_DID, session.did);
    setState({ status: 'signedIn', session });
  }, []);

  const signOut = useCallback(async () => {
    if (state.status !== 'signedIn') return;
    try {
      await state.session.signOut();
    } finally {
      store.remove(CURRENT_DID);
      setState({ status: 'signedOut' });
    }
  }, [state]);

  const value = useMemo(() => ({ state, signIn, signOut }), [state, signIn, signOut]);
  return <Context value={value}>{children}</Context>;
}

export function useSession(): SessionContext {
  const ctx = use(Context);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}

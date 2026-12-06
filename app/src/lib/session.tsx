import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createMMKV } from 'react-native-mmkv';

import type { AppSession } from '@/lib/app-session';
import { signInWithGoogle, signOutOfGoogle } from '@/lib/google';
import { assertSupportedHost, isBlueskyHost, UnsupportedHostError } from '@/lib/hosts';
import { oauthClient, onSessionDeleted } from '@/lib/oauth';
import { onPasswordSessionDeleted, PasswordSession } from '@/lib/password-session';

// Sessions are stored per DID (by the OAuth client, or PasswordSession for
// Google users); this remembers which one is current and how it signed in.
const store = createMMKV({ id: 'bspoke.session' });
const CURRENT_DID = 'currentDid';
const CURRENT_KIND = 'currentKind'; // 'oauth' (default) or 'google'

async function restoreSession(did: string): Promise<AppSession> {
  if (store.getString(CURRENT_KIND) === 'google') {
    const session = await PasswordSession.restore(did);
    if (!session) throw new Error('no stored session');
    return session;
  }
  return oauthClient.restore(did);
}

type State =
  | { status: 'restoring' }
  | { status: 'signedOut' }
  | { status: 'signedIn'; session: AppSession };

type SessionContext = {
  state: State;
  signIn: (handle: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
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
    restoreSession(did).then(
      (session) => setState({ status: 'signedIn', session }),
      () => {
        store.remove(CURRENT_DID);
        setState({ status: 'signedOut' });
      },
    );
  }, []);

  useEffect(() => {
    const ended = (did: string) => {
      if (store.getString(CURRENT_DID) !== did) return;
      store.remove(CURRENT_DID);
      setState({ status: 'signedOut' });
    };
    const offOAuth = onSessionDeleted(ended);
    const offPassword = onPasswordSessionDeleted(ended);
    return () => {
      offOAuth();
      offPassword();
    };
  }, []);

  const signIn = useCallback(async (handle: string) => {
    await assertSupportedHost(handle);
    const session = await oauthClient.signIn(handle);
    if (isBlueskyHost(session.serverMetadata.issuer)) {
      // Backstop for accounts the lookup above missed.
      await session.signOut().catch(() => {});
      throw new UnsupportedHostError();
    }
    store.set(CURRENT_DID, session.did);
    store.set(CURRENT_KIND, 'oauth');
    setState({ status: 'signedIn', session });
  }, []);

  const signInGoogle = useCallback(async () => {
    const session = await PasswordSession.create(await signInWithGoogle());
    store.set(CURRENT_DID, session.did);
    store.set(CURRENT_KIND, 'google');
    setState({ status: 'signedIn', session });
  }, []);

  const signOut = useCallback(async () => {
    if (state.status !== 'signedIn') return;
    try {
      await state.session.signOut();
      if (store.getString(CURRENT_KIND) === 'google') await signOutOfGoogle();
    } finally {
      store.remove(CURRENT_DID);
      store.remove(CURRENT_KIND);
      setState({ status: 'signedOut' });
    }
  }, [state]);

  const value = useMemo(
    () => ({ state, signIn, signInWithGoogle: signInGoogle, signOut }),
    [state, signIn, signInGoogle, signOut],
  );
  return <Context value={value}>{children}</Context>;
}

export function useSession(): SessionContext {
  const ctx = use(Context);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}

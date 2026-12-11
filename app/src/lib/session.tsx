import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createMMKV } from 'react-native-mmkv';

import { deleteAccount as apiDeleteAccount } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { signInWithApple } from '@/lib/apple';
import { signInWithGoogle, signOutOfGoogle } from '@/lib/google';
import { assertSupportedHost, isBlueskyHost, isOurHost, UnsupportedHostError } from '@/lib/hosts';
import { getPendingInvite } from '@/lib/invite';
import { setLiveSession } from '@/lib/live';
import { unregisterCurrent } from '@/lib/push';
import { oauthClient, onSessionDeleted, requiredScopes } from '@/lib/oauth';
import { onPasswordSessionDeleted, PasswordSession } from '@/lib/password-session';

// Sessions are stored per DID (by the OAuth client, or PasswordSession for
// Google and Apple users); this remembers which one is current and how it
// signed in.
const store = createMMKV({ id: 'bspoke.session' });
const CURRENT_DID = 'currentDid';
const CURRENT_KIND = 'currentKind'; // 'oauth' (default), 'google' or 'apple'
// Set when a Google or Apple sign-in creates the account, until the user confirms a
// handle, so the handle screen comes back if the app closes first.
const HANDLE_PENDING = 'handlePending';

/** Google and Apple users have accounts the backend made: password sessions. */
function bridged(): boolean {
  const kind = store.getString(CURRENT_KIND);
  return kind === 'google' || kind === 'apple';
}

async function restoreSession(did: string): Promise<AppSession> {
  if (bridged()) {
    const session = await PasswordSession.restore(did);
    if (!session) throw new Error('no stored session');
    return session;
  }
  const session = await oauthClient.restore(did);
  // A session granted before an update lacks the scopes for newer backend
  // methods, and the PDS won't widen it: end it so the user signs in again.
  const granted = new Set((await session.getTokenInfo(false)).scope.split(' '));
  if (requiredScopes.some((s) => !granted.has(s))) {
    await session.signOut().catch(() => {});
    throw new Error('session predates the current scopes');
  }
  return session;
}

type State =
  | { status: 'restoring' }
  | { status: 'signedOut' }
  | {
      status: 'signedIn';
      session: AppSession;
      /** Google and Apple accounts manage their handle in the app; OAuth accounts do it on their own PDS. */
      canEditHandle: boolean;
      /** How the user signed in. */
      kind: 'oauth' | 'google' | 'apple';
      /**
       * Whether the account lives on bspoke's PDS: every Google and Apple
       * account, and OAuth accounts made there. Deleting one deletes the
       * account and its messages, not only its place in bspoke.
       */
      hostedByUs: boolean;
      /** ok: show the app; choose: first-time handle screen; edit: "Change handle". */
      handle: 'ok' | 'choose' | 'edit';
    };

type SessionContext = {
  state: State;
  signIn: (handle: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signInWithApple: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Deletes the account, then signs out; an Apple account passes a fresh authorization code. */
  deleteAccount: (appleCode?: string) => Promise<{ appleRevoked?: boolean }>;
  /** Opens the handle screen ("Change handle"). */
  editHandle: () => void;
  /** Closes the handle screen (saved, kept, or cancelled). */
  finishHandle: () => void;
};

function signedIn(session: AppSession): State {
  const ours = bridged();
  const kind = store.getString(CURRENT_KIND);
  return {
    status: 'signedIn',
    session,
    canEditHandle: ours,
    kind: kind === 'google' || kind === 'apple' ? kind : 'oauth',
    hostedByUs: ours || onOurPDS(session),
    handle: ours && store.getString(HANDLE_PENDING) === session.did ? 'choose' : 'ok',
  };
}

// An OAuth session's authorization server; bspoke's PDS is its own.
function onOurPDS(session: AppSession): boolean {
  const issuer = (session as { serverMetadata?: { issuer?: string } }).serverMetadata?.issuer;
  return typeof issuer === 'string' && isOurHost(issuer);
}

const Context = createContext<SessionContext | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>(() =>
    store.getString(CURRENT_DID) ? { status: 'restoring' } : { status: 'signedOut' },
  );

  useEffect(() => {
    const did = store.getString(CURRENT_DID);
    if (!did) return;
    restoreSession(did).then(
      (session) => setState(signedIn(session)),
      () => {
        store.remove(CURRENT_DID);
        setState({ status: 'signedOut' });
      },
    );
  }, []);

  // Live updates follow the signed-in session.
  const liveSession = state.status === 'signedIn' ? state.session : null;
  useEffect(() => {
    setLiveSession(liveSession);
  }, [liveSession]);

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
    setState(signedIn(session));
  }, []);

  const signInProvider = useCallback(async (kind: 'google' | 'apple') => {
    const run = kind === 'google' ? signInWithGoogle : signInWithApple;
    const { created, ...data } = await run(getPendingInvite());
    const session = await PasswordSession.create(data);
    store.set(CURRENT_DID, session.did);
    store.set(CURRENT_KIND, kind);
    if (created) store.set(HANDLE_PENDING, session.did);
    setState(signedIn(session));
  }, []);
  const signInGoogle = useCallback(() => signInProvider('google'), [signInProvider]);
  const signInApple = useCallback(() => signInProvider('apple'), [signInProvider]);

  const signOut = useCallback(async () => {
    if (state.status !== 'signedIn') return;
    try {
      await unregisterCurrent(state.session);
      await state.session.signOut();
      if (store.getString(CURRENT_KIND) === 'google') await signOutOfGoogle();
    } finally {
      store.remove(CURRENT_DID);
      store.remove(CURRENT_KIND);
      store.remove(HANDLE_PENDING);
      setState({ status: 'signedOut' });
    }
  }, [state]);

  // The account is gone on success, so only local state is cleared: there's
  // no push token or PDS session left to end.
  const deleteAccount = useCallback(
    async (appleCode?: string) => {
      if (state.status !== 'signedIn') return {};
      const result = await apiDeleteAccount(state.session, appleCode);
      try {
        await state.session.signOut().catch(() => {});
        if (store.getString(CURRENT_KIND) === 'google') await signOutOfGoogle().catch(() => {});
      } finally {
        store.remove(CURRENT_DID);
        store.remove(CURRENT_KIND);
        store.remove(HANDLE_PENDING);
        setState({ status: 'signedOut' });
      }
      return result;
    },
    [state],
  );

  const editHandle = useCallback(() => {
    setState((s) => (s.status === 'signedIn' && s.canEditHandle ? { ...s, handle: 'edit' } : s));
  }, []);

  const finishHandle = useCallback(() => {
    store.remove(HANDLE_PENDING);
    setState((s) => (s.status === 'signedIn' ? { ...s, handle: 'ok' } : s));
  }, []);

  const value = useMemo(
    () => ({ state, signIn, signInWithGoogle: signInGoogle, signInWithApple: signInApple, signOut, deleteAccount, editHandle, finishHandle }),
    [state, signIn, signInGoogle, signInApple, signOut, deleteAccount, editHandle, finishHandle],
  );
  return <Context value={value}>{children}</Context>;
}

export function useSession(): SessionContext {
  const ctx = use(Context);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}

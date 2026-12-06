import { GoogleSignin, isErrorWithCode, isSuccessResponse, statusCodes } from '@react-native-google-signin/google-signin';

import { API_URL } from '@/lib/api';
import type { SessionData } from '@/lib/password-session';

// Google Cloud OAuth clients (not secrets). ID tokens are requested for the
// web client, which is the audience the backend accepts; Android matches
// its own client by package name and signing certificate.
GoogleSignin.configure({
  webClientId: '708171874870-47gghlibltrbrtgasm52cge8mgqkmv66.apps.googleusercontent.com',
  iosClientId: '708171874870-tku2rra3c36r08tul00kptuhcpf5pbsj.apps.googleusercontent.com',
});

/** The backend turned the sign-in down; the message is written for the user. */
export class SignInRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInRefused';
  }
}

export class SignInCancelled extends Error {
  constructor() {
    super('Sign-in was cancelled');
    this.name = 'SignInCancelled';
  }
}

/**
 * Runs Google's sign-in, then exchanges the ID token with the backend for a
 * session on our PDS. A first sign-in creates the account, which needs an
 * invite code; existing accounts don't.
 */
export async function signInWithGoogle(inviteCode?: string | null): Promise<SessionData & { created: boolean }> {
  let idToken: string | null;
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const res = await GoogleSignin.signIn();
    if (!isSuccessResponse(res)) throw new SignInCancelled();
    idToken = res.data.idToken;
  } catch (e) {
    if (isErrorWithCode(e) && e.code === statusCodes.SIGN_IN_CANCELLED) throw new SignInCancelled();
    throw e;
  }
  if (!idToken) throw new Error('Google returned no ID token');

  const res = await fetch(`${API_URL}/xrpc/social.bspoke.auth.signInWithGoogle`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(inviteCode ? { idToken, inviteCode } : { idToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Forget the account choice, so trying again (say, with another
    // account, or once invited) shows the picker.
    await signOutOfGoogle();
    if (typeof data.message === 'string' && res.status === 403) throw new SignInRefused(data.message);
    throw new Error(data.message ?? `sign-in failed (${res.status})`);
  }
  return data as SessionData & { created: boolean };
}

/** Forgets the Google account choice, so the next sign-in shows the picker. */
export async function signOutOfGoogle(): Promise<void> {
  await GoogleSignin.signOut().catch(() => {});
}

import * as AppleAuthentication from 'expo-apple-authentication';
import { createMMKV } from 'react-native-mmkv';

import { exchange, SignInCancelled, type ProviderSession } from '@/lib/provider-sign-in';

// Apple shares the user's name only on their very first authorization. If
// that sign-in then fails (no invite yet, say), the next one comes without
// it, so it's kept here, by Apple user ID, until an account exists.
const names = createMMKV({ id: 'bspoke.apple-names' });

/** Whether this device offers Sign in with Apple (iOS 13+ only). */
export function appleAvailable(): Promise<boolean> {
  return AppleAuthentication.isAvailableAsync().catch(() => false);
}

/**
 * Runs Sign in with Apple, then exchanges the identity token with the
 * backend for a session on our PDS.
 */
export async function signInWithApple(inviteCode?: string | null): Promise<ProviderSession> {
  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
    });
  } catch (e) {
    if ((e as { code?: string }).code === 'ERR_REQUEST_CANCELED') throw new SignInCancelled();
    throw e;
  }
  if (!credential.identityToken) throw new Error('Apple returned no identity token');

  const given = credential.fullName?.givenName?.trim();
  if (given) names.set(credential.user, given);
  const givenName = given || names.getString(credential.user);

  const body: Record<string, string> = { identityToken: credential.identityToken };
  if (inviteCode) body.inviteCode = inviteCode;
  if (givenName) body.givenName = givenName;
  const session = await exchange('signInWithApple', body);
  names.remove(credential.user);
  return session;
}

/**
 * Asks Apple again, for account deletion: the authorization code lets the
 * backend revoke bspoke's access to the Apple ID (M5-D4).
 */
export async function appleAuthorizationCode(): Promise<string> {
  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({ requestedScopes: [] });
  } catch (e) {
    if ((e as { code?: string }).code === 'ERR_REQUEST_CANCELED') throw new SignInCancelled();
    throw e;
  }
  if (!credential.authorizationCode) throw new Error('Apple returned no authorization code');
  return credential.authorizationCode;
}

import { API_URL } from '@/lib/api';
import type { SessionData } from '@/lib/password-session';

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

export type ProviderSession = SessionData & { created: boolean };

/**
 * Exchanges a Google or Apple token with the backend for a session on our
 * PDS (social.bspoke.auth.signInWith*). A first sign-in creates the account,
 * which needs an invite code; existing accounts don't.
 */
export async function exchange(method: string, body: Record<string, string>): Promise<ProviderSession> {
  const res = await fetch(`${API_URL}/xrpc/social.bspoke.auth.${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (typeof data.message === 'string' && res.status === 403) throw new SignInRefused(data.message);
    throw new Error(data.message ?? `sign-in failed (${res.status})`);
  }
  return data as ProviderSession;
}

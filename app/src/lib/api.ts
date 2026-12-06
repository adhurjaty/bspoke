import type { OAuthSession } from '@atproto/oauth-client-expo';
import { social } from '@bspoke/lexicons';

// The bspoke backend. Calls carry a service-auth token from the user's PDS,
// scoped to one method (the OAuth scope lists which ones; see
// deploy/web/public/oauth-client-metadata.json).
const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'https://api.bspoke.social';
const API_AUD = `did:web:${encodeURIComponent(new URL(API_URL).host)}#bspoke_api`;

export type Group = social.bspoke.group.defs.GroupView;

/** An XRPC error from the backend or the PDS. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function getGroups(session: OAuthSession): Promise<{ groups: Group[] }> {
  return call(session, 'GET', 'social.bspoke.group.getGroups');
}

/**
 * Creates a group. Pass the same clientKey when retrying a failed attempt,
 * so the backend finishes that group instead of starting another.
 */
export function createGroup(
  session: OAuthSession,
  input: { name: string; description?: string; clientKey: string },
): Promise<Group> {
  return call(session, 'POST', 'social.bspoke.group.createGroup', input);
}

/**
 * A key for createGroup's clientKey. It only has to be unique among one
 * user's own create requests (it's not a secret), so Math.random is enough.
 */
export function newClientKey(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
}

async function call<T>(session: OAuthSession, method: 'GET' | 'POST', nsid: string, body?: unknown): Promise<T> {
  const token = await serviceAuth(session, nsid);
  const res = await fetch(`${API_URL}/xrpc/${nsid}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parse<T>(res);
}

async function serviceAuth(session: OAuthSession, lxm: string): Promise<string> {
  const q = new URLSearchParams({ aud: API_AUD, lxm });
  const res = await session.fetchHandler(`/xrpc/com.atproto.server.getServiceAuth?${q}`);
  const { token } = await parse<{ token: string }>(res);
  return token;
}

async function parse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'UnknownError', data.message ?? `HTTP ${res.status}`);
  return data as T;
}

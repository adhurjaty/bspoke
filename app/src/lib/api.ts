import { social } from '@bspoke/lexicons';

import type { AppSession } from '@/lib/app-session';
import { tokenExpiry } from '@/lib/jwt';

// The bspoke backend. Calls carry a service-auth token from the user's PDS,
// scoped to one method (the OAuth scope lists which ones; see
// deploy/web/public/oauth-client-metadata.json).
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'https://api.bspoke.social';
const API_AUD = `did:web:${encodeURIComponent(new URL(API_URL).host)}#bspoke_api`;

export type Group = social.bspoke.group.defs.GroupView;
export type Member = social.bspoke.group.defs.MemberView;
export type InviteLink = social.bspoke.group.defs.InviteLink;
export type MessageView = social.bspoke.chat.defs.MessageView;
export type Topic = social.bspoke.group.defs.TopicView;
export type FeedItem = social.bspoke.feed.defs.FeedItem;
export type ReportView = social.bspoke.moderation.defs.ReportView;
export type BlockView = social.bspoke.moderation.defs.BlockView;
export type ReportReason = 'spam' | 'harassment' | 'other';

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

export function getGroups(session: AppSession): Promise<{ groups: Group[] }> {
  return call(session, 'GET', 'social.bspoke.group.getGroups');
}

/**
 * Creates a group. Pass the same clientKey when retrying a failed attempt,
 * so the backend finishes that group instead of starting another.
 */
export function createGroup(
  session: AppSession,
  input: { name: string; description?: string; clientKey: string },
): Promise<Group> {
  return call(session, 'POST', 'social.bspoke.group.createGroup', input);
}

/**
 * Creates a subgroup of a top-level group: the caller plus the chosen
 * members of the parent. A secret one isn't listed to the parent's other
 * members. Retry with the same clientKey, as for createGroup.
 */
export function createSubgroup(
  session: AppSession,
  input: { parent: string; name: string; members: string[]; secret: boolean; clientKey: string },
): Promise<Group> {
  return call(session, 'POST', 'social.bspoke.group.createSubgroup', input);
}

/** Finds a group or subgroup by space in getGroups' two-level list. */
export function findGroup(groups: Group[], space: string): Group | null {
  for (const g of groups) {
    if (g.space === space) return g;
    const sub = g.subgroups?.find((s) => s.space === space);
    if (sub) return sub;
  }
  return null;
}

/** The name of the group an invite code belongs to. Public: no session needed. */
export async function getInvitePreview(code: string): Promise<{ name: string }> {
  const res = await fetch(`${API_URL}/xrpc/social.bspoke.group.getInvitePreview?${new URLSearchParams({ code })}`);
  return parse(res);
}

/** Joins the group an invite code belongs to (a no-op if already a member). */
export function joinGroup(session: AppSession, code: string): Promise<Group> {
  return call(session, 'POST', 'social.bspoke.group.joinGroup', { code });
}

/** The group's invite link (owner only), created on first use. */
export function getInviteLink(session: AppSession, space: string): Promise<InviteLink> {
  return call(session, 'GET', `social.bspoke.group.getInviteLink?${new URLSearchParams({ space })}`);
}

/** Replaces the group's invite link; the old one stops working. */
export function resetInviteLink(session: AppSession, space: string): Promise<InviteLink> {
  return call(session, 'POST', 'social.bspoke.group.resetInviteLink', { space });
}

export function getMembers(session: AppSession, space: string): Promise<{ members: Member[] }> {
  return call(session, 'GET', `social.bspoke.group.getMembers?${new URLSearchParams({ space })}`);
}

export function leaveGroup(session: AppSession, space: string): Promise<void> {
  return call(session, 'POST', 'social.bspoke.group.leaveGroup', { space });
}

/** Renames a group or subgroup (owner only); leaving out description clears it. */
export function updateGroup(
  session: AppSession,
  input: { space: string; name: string; description?: string },
): Promise<Group> {
  return call(session, 'POST', 'social.bspoke.group.updateGroup', input);
}

/** Your own alias (M8-D5), if you set one. */
export function getProfile(session: AppSession): Promise<{ displayName?: string }> {
  return call(session, 'GET', 'social.bspoke.chat.getProfile');
}

/** Sets your alias, shown instead of your handle in your groups; "" clears it. */
export function putProfile(session: AppSession, displayName: string): Promise<{ displayName?: string }> {
  return call(session, 'POST', 'social.bspoke.chat.putProfile', { displayName });
}

export type ViewerChoice = { space: string; topic: string; viewer: string; updatedAt: string };

/** The viewer you chose for each channel where you chose one (M11-D1). */
export function getViewerChoices(session: AppSession): Promise<{ choices: ViewerChoice[] }> {
  return call(session, 'GET', 'social.bspoke.actor.getViewerChoices');
}

/** Sets your viewer for one channel; leaving out viewer clears it (the default). */
export function putViewerChoice(session: AppSession, input: { space: string; topic: string; viewer?: string }): Promise<void> {
  return call(session, 'POST', 'social.bspoke.actor.putViewerChoice', input);
}

/** Makes an image (a square JPEG, see prepareIcon) a group's icon (owner only). */
export async function putIcon(session: AppSession, space: string, image: { bytes: Uint8Array<ArrayBuffer>; mimeType: string }): Promise<Group> {
  const lxm = 'social.bspoke.group.putIcon';
  const token = await serviceAuth(session, lxm);
  return timed(async (signal) => {
    const res = await fetch(`${API_URL}/xrpc/${lxm}?${new URLSearchParams({ space })}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': image.mimeType },
      body: image.bytes,
      signal,
    });
    return parse<Group>(res);
  }, 60_000);
}

/** Removes a group's icon (owner only); its initials show again. */
export function deleteIcon(session: AppSession, space: string): Promise<Group> {
  return call(session, 'POST', 'social.bspoke.group.deleteIcon', { space });
}

export function removeMember(session: AppSession, space: string, member: string): Promise<void> {
  return call(session, 'POST', 'social.bspoke.group.removeMember', { space, member });
}

/** Pins a topic channel (any member); returns it, or the existing one with the same slug. */
export function createTopic(session: AppSession, space: string, name: string): Promise<Topic> {
  return call(session, 'POST', 'social.bspoke.group.createTopic', { space, name });
}

/** A page of the home feed: messages from all your groups and subgroups, newest first. */
export function getHome(session: AppSession, params: { cursor?: string; limit?: number } = {}): Promise<{ feed: FeedItem[]; cursor?: string }> {
  const q = new URLSearchParams();
  if (params.cursor) q.set('cursor', params.cursor);
  if (params.limit) q.set('limit', String(params.limit));
  return call(session, 'GET', `social.bspoke.feed.getHome${q.size ? `?${q}` : ''}`);
}

/** A page of a group's messages, newest first; pass the returned cursor for older ones. */
export function getMessages(
  session: AppSession,
  params: { space: string; topic?: string; cursor?: string; limit?: number },
): Promise<{ messages: MessageView[]; cursor?: string }> {
  const q = new URLSearchParams({ space: params.space });
  if (params.topic) q.set('topic', params.topic);
  if (params.cursor) q.set('cursor', params.cursor);
  if (params.limit) q.set('limit', String(params.limit));
  return call(session, 'GET', `social.bspoke.chat.getMessages?${q}`);
}

/** Registers this device for pushes about new messages (M4 T1). */
export function registerPush(session: AppSession, token: string, platform: 'android' | 'ios'): Promise<void> {
  return call(session, 'POST', 'social.bspoke.notification.registerPush', { token, platform });
}

/** Stops pushes to this device. */
export function unregisterPush(session: AppSession, token: string): Promise<void> {
  return call(session, 'POST', 'social.bspoke.notification.unregisterPush', { token });
}

/** Reports someone else's message to the group's owner. */
export function createReport(
  session: AppSession,
  input: { space: string; message: string; reason: ReportReason; note?: string },
): Promise<void> {
  return call(session, 'POST', 'social.bspoke.moderation.createReport', input);
}

/** The group's open reports (owner only). */
export function getReports(session: AppSession, space: string): Promise<{ reports: ReportView[] }> {
  return call(session, 'GET', `social.bspoke.moderation.getReports?${new URLSearchParams({ space })}`);
}

/** Closes a message's reports without acting on it (owner only). */
export function dismissReports(session: AppSession, space: string, message: string): Promise<void> {
  return call(session, 'POST', 'social.bspoke.moderation.dismissReports', { space, message });
}

/** Hides a message in bspoke for everyone (owner only). */
export function takedown(session: AppSession, space: string, message: string): Promise<void> {
  return call(session, 'POST', 'social.bspoke.moderation.takedown', { space, message });
}

/** Hides an account's messages from you everywhere in bspoke. */
export function blockAccount(session: AppSession, subject: string): Promise<void> {
  return call(session, 'POST', 'social.bspoke.moderation.blockAccount', { subject });
}

export function unblockAccount(session: AppSession, subject: string): Promise<void> {
  return call(session, 'POST', 'social.bspoke.moderation.unblockAccount', { subject });
}

export function getBlocks(session: AppSession): Promise<{ blocks: BlockView[] }> {
  return call(session, 'GET', 'social.bspoke.moderation.getBlocks');
}

/**
 * Deletes the caller's account (M5-D4). An Apple account passes the code
 * from a fresh Sign in with Apple so the backend can revoke bspoke's access;
 * appleRevoked says whether that worked. Allowed longer than other calls:
 * the backend hands groups over and removes the account from each one.
 */
export function deleteAccount(session: AppSession, appleAuthorizationCode?: string): Promise<{ appleRevoked?: boolean }> {
  return call(session, 'POST', 'social.bspoke.auth.deleteAccount', appleAuthorizationCode ? { appleAuthorizationCode } : {}, 120_000);
}

/**
 * A key for createGroup's clientKey. It only has to be unique among one
 * user's own create requests (it's not a secret), so Math.random is enough.
 */
export function newClientKey(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
}

/**
 * How long a request may take. React Native's Android networking has no
 * read timeout, so a request sent on a connection that died with the
 * network (airplane mode, a Wi-Fi change) would otherwise wait forever.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

/** Runs a request with a signal that aborts it after ms (it rejects, not with an ApiError). */
export async function timed<T>(run: (signal: AbortSignal) => Promise<T>, ms = REQUEST_TIMEOUT_MS): Promise<T> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ms);
  try {
    return await run(abort.signal);
  } finally {
    clearTimeout(timer);
  }
}

// path is the method's NSID, plus a query string for GETs.
async function call<T>(session: AppSession, method: 'GET' | 'POST', path: string, body?: unknown, ms = REQUEST_TIMEOUT_MS): Promise<T> {
  const token = await serviceAuth(session, path.split('?')[0]);
  return timed(async (signal) => {
    const res = await fetch(`${API_URL}/xrpc/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    return parse<T>(res);
  }, ms);
}

/** A service-auth token for one backend method (lxm), from the user's PDS. */
export async function serviceAuth(session: AppSession, lxm: string): Promise<string> {
  const q = new URLSearchParams({ aud: API_AUD, lxm });
  return timed(async (signal) => {
    const res = await session.fetchHandler(`/xrpc/com.atproto.server.getServiceAuth?${q}`, { signal });
    const { token } = await parse<{ token: string }>(res);
    return token;
  });
}

// Service-auth tokens kept for reuse, by account and method (M8-D3: image
// loads would otherwise ask the PDS for a token per image).
const tokens = new Map<string, { token: string; expires: number }>();
// A kept token is used until this long before it expires.
const TOKEN_MARGIN_MS = 60_000;
const fetching = new Map<string, Promise<{ token: string; expires: number }>>();

/**
 * A service-auth token for lxm, reused until shortly before it expires. For
 * requests the app makes often (image loads); others ask each time.
 */
export async function cachedServiceAuth(session: AppSession, lxm: string): Promise<{ token: string; expires: number }> {
  const key = `${session.did}|${lxm}`;
  const kept = tokens.get(key);
  if (kept && kept.expires - Date.now() > TOKEN_MARGIN_MS) return kept;
  // A screen of images asks at once: one request for all of them.
  let pending = fetching.get(key);
  if (!pending) {
    pending = serviceAuth(session, lxm)
      .then((token) => {
        // No exp claim: kept for a minute past the margin, then asked again.
        const fresh = { token, expires: tokenExpiry(token) ?? Date.now() + TOKEN_MARGIN_MS * 2 };
        tokens.set(key, fresh);
        return fresh;
      })
      .finally(() => fetching.delete(key));
    fetching.set(key, pending);
  }
  return pending;
}

/** Where a group's icon loads from (social.bspoke.group.getIcon, with service auth). */
export function iconUrl(space: string, cid: string): string {
  return `${API_URL}/xrpc/social.bspoke.group.getIcon?${new URLSearchParams({ space, cid })}`;
}

/** Where an image in a message loads from (social.bspoke.chat.getImage, with service auth). */
export function imageUrl(message: string, cid: string): string {
  return `${API_URL}/xrpc/social.bspoke.chat.getImage?${new URLSearchParams({ message, cid })}`;
}

async function parse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'UnknownError', data.message ?? `HTTP ${res.status}`);
  return data as T;
}

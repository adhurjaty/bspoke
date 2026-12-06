import { social } from '@bspoke/lexicons';

import { ApiError } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';

const message = social.bspoke.chat.message;

export type ChatMessage = social.bspoke.chat.message.Main;

/** Builds a chat message record, validated against the bspoke lexicon (throws if it isn't valid, e.g. too long). */
export function newMessage(text: string, topic = 'general', createdAt = new Date()): ChatMessage {
  return message.$parse({
    $type: message.$type,
    text,
    topic,
    createdAt: createdAt.toISOString(),
  });
}

/**
 * Writes a message to the group's space, in the sender's own repo on their
 * own PDS. Resolves once the PDS accepts it ("Sent"); the backend confirms
 * it later, when the indexer has it.
 */
export function sendMessage(session: AppSession, space: string, record: ChatMessage): Promise<{ uri: string; cid: string }> {
  return write(session, 'createRecord', { space, repo: session.did, collection: message.$type, record });
}

/**
 * Replaces one of your messages with an edited record (same key, so the
 * same message). Keep its topic and createdAt; the backend marks it edited.
 */
export function editMessage(session: AppSession, space: string, uri: string, record: ChatMessage): Promise<unknown> {
  return write(session, 'putRecord', { space, repo: session.did, collection: message.$type, rkey: rkeyOf(uri), record });
}

/** Deletes one of your messages from your repo; members stop seeing it. */
export function deleteMessage(session: AppSession, space: string, uri: string): Promise<unknown> {
  return write(session, 'deleteRecord', { space, repo: session.did, collection: message.$type, rkey: rkeyOf(uri) });
}

/** The record key: the last segment of a message URI. */
export function rkeyOf(uri: string): string {
  return uri.slice(uri.lastIndexOf('/') + 1);
}

// A space write on the sender's own PDS.
async function write(session: AppSession, method: string, body: object) {
  const res = await session.fetchHandler(`/xrpc/com.atproto.space.${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'UnknownError', data.message ?? `HTTP ${res.status}`);
  return data;
}

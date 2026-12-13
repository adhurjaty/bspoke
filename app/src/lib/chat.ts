import { social } from '@bspoke/lexicons';

import { ApiError, timed } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';

const message = social.bspoke.chat.message;
const reaction = social.bspoke.chat.reaction;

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
 * own PDS, under the record key rkey (a TID from nextTid). Resolves once the
 * PDS accepts it ("Sent"); the backend confirms it later, when the indexer
 * has it. Sending the same rkey again fails with RecordAlreadyExists, so a
 * send that timed out can be retried without making a second message.
 */
export function sendMessage(session: AppSession, space: string, record: ChatMessage, rkey: string): Promise<{ uri: string; cid: string }> {
  return write(session, 'createRecord', { space, repo: session.did, collection: message.$type, rkey, record });
}

/** The URI a message of did's gets in space under rkey. */
export function messageUri(space: string, did: string, rkey: string): string {
  return `${space}/${did}/${message.$type}/${rkey}`;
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

/** Builds a reaction record (throws if it isn't valid, e.g. not a single emoji). */
export function newReaction(subject: { uri: string; cid: string }, emoji: string, createdAt = new Date()) {
  return reaction.$parse({ $type: reaction.$type, subject, emoji, createdAt: createdAt.toISOString() });
}

/**
 * Writes a reaction to the group's space under rkey (a TID from nextTid).
 * As with messages, sending the same rkey again fails with
 * RecordAlreadyExists, so a retry can't make a second reaction.
 */
export function sendReaction(session: AppSession, space: string, record: ReturnType<typeof newReaction>, rkey: string): Promise<unknown> {
  return write(session, 'createRecord', { space, repo: session.did, collection: reaction.$type, rkey, record });
}

/** Deletes one of your reaction records (taking a reaction back). */
export function deleteReaction(session: AppSession, space: string, rkey: string): Promise<unknown> {
  return write(session, 'deleteRecord', { space, repo: session.did, collection: reaction.$type, rkey });
}

/** The record key: the last segment of a message URI. */
export function rkeyOf(uri: string): string {
  return uri.slice(uri.lastIndexOf('/') + 1);
}

// A space write on the sender's own PDS.
function write(session: AppSession, method: string, body: object) {
  return timed(async (signal) => {
    const res = await session.fetchHandler(`/xrpc/com.atproto.space.${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? 'UnknownError', data.message ?? `HTTP ${res.status}`);
    return data;
  });
}

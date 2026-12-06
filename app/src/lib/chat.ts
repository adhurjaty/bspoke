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
export async function sendMessage(
  session: AppSession,
  space: string,
  record: ChatMessage,
): Promise<{ uri: string; cid: string }> {
  const res = await session.fetchHandler('/xrpc/com.atproto.space.createRecord', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ space, repo: session.did, collection: message.$type, record }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'UnknownError', data.message ?? `HTTP ${res.status}`);
  return data;
}

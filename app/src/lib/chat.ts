import { social } from '@bspoke/lexicons';

const message = social.bspoke.chat.message;

export type ChatMessage = social.bspoke.chat.message.Main;

/** Builds a chat message record, validated against the bspoke lexicon. */
export function newMessage(text: string, topic = 'general'): ChatMessage {
  return message.$parse({
    $type: message.$type,
    text,
    topic,
    createdAt: new Date().toISOString(),
  });
}

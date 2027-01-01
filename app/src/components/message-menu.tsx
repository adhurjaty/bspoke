// A message's long-press menu (M11 T5, lifted out of chat.tsx): quick
// reactions and the full picker, Copy (M10-D2: web viewers have no text
// selection, so the menu copies), edit and delete for your own messages,
// report, block and takedown for others'. The chat screen opens it from a
// long-press, the viewer host from a viewer's `menu.open`.

import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Alert } from 'react-native';

import { ActionSheet, type SheetAction } from '@/components/action-sheet';
import type { ComposerHandle } from '@/components/composer';
import { EmojiPicker, QuickReactions } from '@/components/reactions';
import { blockAccount, takedown, type MessageView } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { apiErrorMessage } from '@/lib/errors';
import { imagesSummary } from '@/lib/image-format';
import { personName, personNameWithHandle } from '@/lib/names';
import type { Chat } from '@/lib/use-chat';

/** How a message reads in a sheet title or a report: its text, or what it holds. */
export function summary(m: { text: string; images?: { mimeType: string }[] }): string {
  return m.text || imagesSummary(m.images);
}

type Options = {
  session: AppSession | null;
  space: string;
  /** The group's owner, who can take messages down; null if not known. */
  owner: string | null;
  chat: Pick<Chat, 'react' | 'remove' | 'refresh'>;
  /** Where Edit puts the message. */
  composer: React.RefObject<ComposerHandle | null>;
  /** After a block or takedown, with which messages are now hidden. */
  onRemoved?: (match: (m: MessageView) => boolean) => void;
};

export function useMessageMenu({ session, space, owner, chat, composer, onRemoved }: Options): { open: (m: MessageView) => void; element: ReactNode } {
  const [sheet, setSheet] = useState<{ m: MessageView; title: string; actions: SheetAction[] } | null>(null);
  // The message the full emoji picker is open for.
  const [picking, setPicking] = useState<MessageView | null>(null);

  // Adds or takes back a reaction; the change shows at once.
  const react = (m: MessageView, emoji: string): string | null => {
    const err = chat.react(m, emoji);
    if (err) Alert.alert('Couldn’t react', err);
    return err;
  };

  const copy = (m: MessageView): SheetAction[] =>
    m.text ? [{ label: 'Copy', onPress: () => void Clipboard.setStringAsync(m.text) }] : [];

  // Your own messages.
  const mine = (m: MessageView) => {
    const list: SheetAction[] = [
      ...copy(m),
      { label: 'Edit', onPress: () => composer.current?.startEditing(m) },
      {
        label: 'Delete',
        destructive: true,
        onPress: () =>
          Alert.alert('Delete this message?', 'It’s removed for everyone in the group.', [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Delete',
              style: 'destructive',
              onPress: async () => {
                composer.current?.stopEditing(m.uri);
                const err = await chat.remove(m);
                if (err) Alert.alert('Couldn’t delete it', err);
              },
            },
          ]),
      },
    ];
    setSheet({ m, title: `You: ${summary(m).slice(0, 80)}`, actions: list });
  };

  // Someone else's message.
  const others = (m: MessageView) => {
    const who = m.author.displayName || m.author.handle ? personName(m.author) : 'this person';
    // The handle beside an alias, so a copied name can be told apart.
    const full = m.author.displayName || m.author.handle ? personNameWithHandle(m.author) : 'this person';
    const list: SheetAction[] = [
      ...copy(m),
      {
        label: 'Report',
        onPress: () => router.push({ pathname: '/report', params: { space, message: m.uri, author: full, text: summary(m).slice(0, 280) } }),
      },
      {
        label: `Block ${who}`,
        destructive: true,
        onPress: () =>
          Alert.alert(`Block ${who}?`, 'You won’t see their messages anywhere in bspoke or get notified about them. They aren’t told. You can unblock them from your account.', [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Block',
              style: 'destructive',
              onPress: async () => {
                try {
                  await blockAccount(session!, m.author.did);
                  chat.refresh();
                  onRemoved?.((x) => x.author.did === m.author.did);
                } catch (e) {
                  Alert.alert('Couldn’t block', apiErrorMessage(e, 'block'));
                }
              },
            },
          ]),
      },
    ];
    if (owner && owner === session?.did) {
      list.push({
        label: 'Take down',
        destructive: true,
        onPress: () =>
          Alert.alert('Take this message down?', 'It’s hidden in bspoke for everyone, including later edits. The author’s copy stays in their account.', [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Take down',
              style: 'destructive',
              onPress: async () => {
                try {
                  await takedown(session!, space, m.uri);
                  chat.refresh();
                  onRemoved?.((x) => x.uri === m.uri);
                } catch (e) {
                  Alert.alert('Couldn’t take it down', apiErrorMessage(e, 'take it down'));
                }
              },
            },
          ]),
      });
    }
    setSheet({ m, title: `${full}: ${summary(m).slice(0, 80)}`, actions: list });
  };

  const open = (m: MessageView) => (m.author.did === session?.did ? mine(m) : others(m));

  const element = (
    <>
      <ActionSheet
        title={sheet?.title}
        header={
          sheet && (
            <QuickReactions
              m={sheet.m}
              me={session?.did}
              onPick={(e) => {
                setSheet(null);
                react(sheet.m, e);
              }}
              onMore={() => {
                const m = sheet.m;
                setSheet(null);
                // iOS won't present a modal while another is still closing.
                setTimeout(() => setPicking(m), 350);
              }}
            />
          )
        }
        actions={sheet?.actions ?? null}
        onClose={() => setSheet(null)}
      />
      <EmojiPicker visible={picking !== null} onPick={(e) => (picking ? chat.react(picking, e) : null)} onClose={() => setPicking(null)} />
    </>
  );

  return { open, element };
}

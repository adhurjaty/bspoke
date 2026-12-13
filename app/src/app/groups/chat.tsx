import { router, Stack, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { SafeAreaView } from 'react-native-screens/experimental';

import { ActionSheet, type SheetAction } from '@/components/action-sheet';
import { EmojiPicker, QuickReactions, ReactionChips } from '@/components/reactions';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { blockAccount, findGroup, getGroups, takedown, type MessageView } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import { useChat, type Outgoing } from '@/lib/use-chat';

// iOS draws the header and tab bar over the screen, and its automatic insets
// land on the wrong edges of an inverted list (it's flipped), so the chat
// pads for both bars itself. Android's native tabs already pad the screen.
const BARS = { top: Platform.OS === 'ios', bottom: Platform.OS === 'ios' };

/** How long a long-press on a just-sent message waits for it to be confirmed. */
const AWAIT_CONFIRM_MS = 5_000;

type Row = { kind: 'message'; m: MessageView } | { kind: 'outgoing'; o: Outgoing };

const STATUS: Record<Outgoing['state'], string> = {
  sending: 'Sending…',
  queued: 'Queued: sends when you’re back online',
  sent: 'Sent',
  delayed: 'Delayed: not confirmed yet',
  failed: 'Not sent. Tap to retry.',
};

/** A topic's messages and the composer. */
export default function ChatScreen() {
  const params = useLocalSearchParams<{
    space: string;
    topic?: string;
    topicName?: string;
    name?: string;
    from?: string; // 'home': opened from the feed, so offer the group screen
  }>();
  const { space, topic = 'general', from } = params;
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  // The group's owner (who can take messages down), and, when opened from
  // Home or a push, the topic's display name and the group's name.
  const [names, setNames] = useState({ topic: params.topicName, group: params.name });
  const [owner, setOwner] = useState<string | null>(null);
  useEffect(() => {
    if (!session) return;
    getGroups(session)
      .then(({ groups }) => {
        const g = findGroup(groups, space);
        const t = g?.topics?.find((x) => x.slug === topic);
        setNames((n) => ({ topic: n.topic ?? t?.name, group: n.group ?? g?.name }));
        setOwner(g?.owner ?? null);
      })
      .catch(() => {}); // the slug, no group name and no owner actions will do
  }, [session, space, topic]);
  // A message's long-press sheet (quick reactions and actions), and the
  // message the full emoji picker is open for.
  const [sheet, setSheet] = useState<{ m: MessageView; title: string; actions: SheetAction[] } | null>(null);
  const [picking, setPicking] = useState<MessageView | null>(null);
  const label = names.topic ?? topic;
  const name = names.group;
  const theme = useTheme();
  const chat = useChat(session, space, topic);
  const [draft, setDraft] = useState('');
  const [composeError, setComposeError] = useState<string | null>(null);
  // The message being edited: the composer saves into it instead of sending.
  const [editing, setEditing] = useState<MessageView | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // Pad by the keyboard's actual overlap with this view, measured in the
  // window. KeyboardAvoidingView measures against its parent, which is wrong
  // both edge to edge on Android and under iOS's overlaid bars.
  const container = useRef<ComponentRef<typeof View>>(null);
  const [keyboardInset, setKeyboardInset] = useState(0);
  useEffect(() => {
    // iOS announces the keyboard before it moves; Android only once it's up.
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (e) => {
      // The measured box includes the padding, so this holds while padded too.
      container.current?.measureInWindow((_x, y, _w, h) => setKeyboardInset(Math.max(0, y + h - e.endCoordinates.screenY)));
    });
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardInset(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // Inverted list: index 0 is at the bottom, so newest first, ours last sent at the very bottom.
  const rows: Row[] = [
    ...[...chat.outgoing].reverse().map((o): Row => ({ kind: 'outgoing', o })),
    ...(chat.messages ?? []).map((m): Row => ({ kind: 'message', m })),
  ];

  const submit = async () => {
    if (editing) {
      setSaving(true);
      const err = await chat.edit(editing, draft);
      setSaving(false);
      setComposeError(err);
      if (!err) stopEditing();
      return;
    }
    const err = chat.send(draft);
    setComposeError(err);
    if (!err) setDraft('');
  };

  const stopEditing = () => {
    setEditing(null);
    setDraft('');
    setComposeError(null);
  };

  // Adds or takes back a reaction; the change shows at once.
  const react = (m: MessageView, emoji: string): string | null => {
    const err = chat.react(m, emoji);
    if (err) Alert.alert('Couldn’t react', err);
    return err;
  };

  // The actions sheet for your own messages.
  const actions = (m: MessageView) => {
    const list: SheetAction[] = [
      {
        label: 'Edit',
        onPress: () => {
          setEditing(m);
          setDraft(m.text);
          setComposeError(null);
          // After the sheet has closed, or the focus goes nowhere.
          setTimeout(() => input.current?.focus(), 250);
        },
      },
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
                if (editing?.uri === m.uri) stopEditing();
                const err = await chat.remove(m);
                if (err) Alert.alert('Couldn’t delete it', err);
              },
            },
          ]),
      },
    ];
    setSheet({ m, title: `You: ${m.text.slice(0, 80)}`, actions: list });
  };

  // The actions sheet for someone else's message.
  const others = (m: MessageView) => {
    const who = m.author.handle ? `@${m.author.handle}` : 'this person';
    const list: SheetAction[] = [
      {
        label: 'Report',
        onPress: () =>
          router.push({ pathname: '/groups/report', params: { space, message: m.uri, author: who, text: m.text.slice(0, 280) } }),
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
                } catch (e) {
                  Alert.alert('Couldn’t take it down', apiErrorMessage(e, 'take it down'));
                }
              },
            },
          ]),
      });
    }
    setSheet({ m, title: `${who}: ${m.text.slice(0, 80)}`, actions: list });
  };

  // A long-press on a message you've just sent, before the backend has
  // confirmed it: its sheet opens once it's confirmed (usually a second or
  // two), or a note says to try again if that takes longer.
  const awaiting = useRef<{ uri: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const awaitConfirm = (uri: string) => {
    if (awaiting.current) clearTimeout(awaiting.current.timer);
    const timer = setTimeout(() => {
      awaiting.current = null;
      Alert.alert('Still sending', 'Try again in a moment.');
    }, AWAIT_CONFIRM_MS);
    awaiting.current = { uri, timer };
  };
  useEffect(() => {
    const w = awaiting.current;
    const m = w && chat.messages?.find((x) => x.uri === w.uri);
    if (!w || !m) return;
    clearTimeout(w.timer);
    awaiting.current = null;
    actions(m);
    // actions is rebuilt each render; only a new message list matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.messages]);
  useEffect(() => () => clearTimeout(awaiting.current?.timer), []);

  const renderRow = ({ item }: { item: Row }) => {
    if (item.kind === 'message') {
      const { m } = item;
      const mine = m.author.did === session?.did;
      const who = mine ? 'You' : m.author.handle ? `@${m.author.handle}` : m.author.did;
      return (
        <View style={[styles.row, mine && styles.mine]}>
        <Pressable
          onLongPress={() => (mine ? actions(m) : others(m))}
          accessibilityHint={mine ? 'Long-press to react, edit or delete' : 'Long-press to react, report or block'}
          style={[styles.bubble, { backgroundColor: mine ? theme.backgroundSelected : theme.backgroundElement }]}>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            {who}
            {m.author.isMember ? '' : ' (removed)'} · {time(m.sentAt)}
            {m.editedAt ? ' · edited' : ''}
          </ThemedText>
          <ThemedText>{m.text}</ThemedText>
        </Pressable>
        <ReactionChips m={m} me={session?.did} onToggle={(e) => react(m, e)} />
        </View>
      );
    }
    const { o } = item;
    return (
      <Pressable
        onPress={() => chat.retry(o.id)}
        onLongPress={
          o.state === 'sending' || o.state === 'sent' || o.state === 'delayed'
            ? () => awaitConfirm(o.uri)
            : undefined
        }
        disabled={o.state !== 'failed' && o.state !== 'queued'}
        accessibilityRole={o.state === 'failed' || o.state === 'queued' ? 'button' : undefined}
        style={[styles.row, styles.mine, styles.bubble, { backgroundColor: theme.backgroundSelected, opacity: o.state === 'sending' ? 0.6 : 1 }]}>
        <ThemedText>{o.text}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary" testID={`status-${o.state}`}>
          {STATUS[o.state]}
          {o.state === 'failed' && o.error ? `\n${o.error}` : ''}
        </ThemedText>
      </Pressable>
    );
  };

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen
        options={{
          title: name ? `${name} · #${label}` : `#${label}`,
          // The chat stays clear of the bars (BARS), so nothing scrolls under them.
          scrollEdgeEffects: { top: 'hidden', bottom: 'hidden' },
          headerRight:
            from === 'home'
              ? () => (
                  <Pressable
                    onPress={() => router.push({ pathname: '/groups/[space]', params: { space } })}
                    accessibilityRole="button"
                    hitSlop={Spacing.two}>
                    <ThemedText type="small" themeColor="textSecondary">
                      Group
                    </ThemedText>
                  </Pressable>
                )
              : undefined,
        }}
      />
      <SafeAreaView edges={BARS} style={styles.container}>
        <View ref={container} style={[styles.container, { paddingBottom: keyboardInset }]}>
          {(chat.offline || chat.catchingUp) && (
            <View
              style={[styles.bar, { backgroundColor: theme.backgroundElement }]}
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              testID={chat.offline ? 'bar-offline' : 'bar-catching-up'}>
              {chat.catchingUp && <ActivityIndicator size="small" />}
              <ThemedText type="small" themeColor="textSecondary">
                {chat.offline ? 'No connection. Messages you send will go out when you’re back.' : 'Catching up…'}
              </ThemedText>
            </View>
          )}
          {chat.messages === null && !chat.error ? (
            <ActivityIndicator style={styles.container} />
          ) : (
            <FlatList
              inverted
              contentInsetAdjustmentBehavior="never"
              data={rows}
              keyExtractor={(r) => (r.kind === 'message' ? r.m.uri : r.o.id)}
              renderItem={renderRow}
              contentContainerStyle={styles.list}
              onEndReached={chat.loadOlder}
              onEndReachedThreshold={0.5}
              refreshControl={<RefreshControl refreshing={chat.refreshing} onRefresh={chat.refresh} />}
              ListFooterComponent={
                rows.length === 0 ? (
                  <ThemedText type="small" themeColor="textSecondary" style={styles.empty}>
                    No messages yet. Say hello.
                  </ThemedText>
                ) : undefined
              }
            />
          )}
          {(chat.error || composeError) && (
            <ThemedText type="small" style={styles.error}>
              {composeError ?? chat.error}
            </ThemedText>
          )}
          {editing && (
            <View style={[styles.editing, { borderTopColor: theme.backgroundSelected }]}>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.container}>
                Editing your message
              </ThemedText>
              <Pressable onPress={stopEditing} accessibilityRole="button" hitSlop={Spacing.two}>
                <ThemedText type="smallBold">Cancel</ThemedText>
              </Pressable>
            </View>
          )}
          <View style={[styles.composer, { borderTopColor: theme.backgroundSelected }]}>
            <TextInput
              ref={input}
              value={draft}
              onChangeText={setDraft}
              placeholder={editing ? 'Edit message' : `Message #${label}`}
              placeholderTextColor={theme.textSecondary}
              multiline
              style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
              accessibilityLabel="Message"
            />
            <Pressable
              onPress={submit}
              disabled={!draft.trim() || !session || saving}
              accessibilityRole="button"
              accessibilityLabel={editing ? 'Save' : 'Send'}
              style={[styles.send, { backgroundColor: theme.text, opacity: draft.trim() && !saving ? 1 : 0.4 }]}>
              <ThemedText type="smallBold" style={{ color: theme.background }}>
                {editing ? 'Save' : 'Send'}
              </ThemedText>
            </Pressable>
          </View>
        </View>
      </SafeAreaView>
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
    </ThemedView>
  );
}

function time(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  list: { padding: Spacing.three, gap: Spacing.two },
  row: { maxWidth: '85%', alignSelf: 'flex-start', alignItems: 'flex-start' },
  mine: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  bubble: { borderRadius: Spacing.three, padding: Spacing.two, paddingHorizontal: Spacing.three, gap: Spacing.half },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two, paddingVertical: Spacing.two, paddingHorizontal: Spacing.three },
  empty: { textAlign: 'center', padding: Spacing.four },
  error: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.one },
  editing: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingHorizontal: Spacing.three, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two, padding: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, maxHeight: 140, fontSize: 16 },
  send: { borderRadius: Spacing.three, paddingVertical: Spacing.two + 2, paddingHorizontal: Spacing.three },
});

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
  const [sheet, setSheet] = useState<{ title: string; actions: SheetAction[] } | null>(null);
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

  // The message actions sheet, for your own messages.
  const actions = (m: MessageView) =>
    Alert.alert('Your message', undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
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
      {
        text: 'Edit',
        onPress: () => {
          setEditing(m);
          setDraft(m.text);
          setComposeError(null);
          // After the alert has closed, or the focus goes nowhere.
          setTimeout(() => input.current?.focus(), 250);
        },
      },
    ]);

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
    setSheet({ title: `${who}: ${m.text.slice(0, 80)}`, actions: list });
  };

  const renderRow = ({ item }: { item: Row }) => {
    if (item.kind === 'message') {
      const { m } = item;
      const mine = m.author.did === session?.did;
      const who = mine ? 'You' : m.author.handle ? `@${m.author.handle}` : m.author.did;
      return (
        <Pressable
          onLongPress={() => (mine ? actions(m) : others(m))}
          accessibilityHint={mine ? 'Long-press to edit or delete' : 'Long-press to report or block'}
          style={[styles.bubble, mine && styles.mine, { backgroundColor: mine ? theme.backgroundSelected : theme.backgroundElement }]}>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            {who}
            {m.author.isMember ? '' : ' (removed)'} · {time(m.sentAt)}
            {m.editedAt ? ' · edited' : ''}
          </ThemedText>
          <ThemedText>{m.text}</ThemedText>
        </Pressable>
      );
    }
    const { o } = item;
    return (
      <Pressable
        onPress={() => chat.retry(o.id)}
        disabled={o.state !== 'failed' && o.state !== 'queued'}
        accessibilityRole={o.state === 'failed' || o.state === 'queued' ? 'button' : undefined}
        style={[styles.bubble, styles.mine, { backgroundColor: theme.backgroundSelected, opacity: o.state === 'sending' ? 0.6 : 1 }]}>
        <ThemedText selectable>{o.text}</ThemedText>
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
      <ActionSheet title={sheet?.title} actions={sheet?.actions ?? null} onClose={() => setSheet(null)} />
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
  bubble: { borderRadius: Spacing.three, padding: Spacing.two, paddingHorizontal: Spacing.three, gap: Spacing.half, maxWidth: '85%', alignSelf: 'flex-start' },
  mine: { alignSelf: 'flex-end' },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two, paddingVertical: Spacing.two, paddingHorizontal: Spacing.three },
  empty: { textAlign: 'center', padding: Spacing.four },
  error: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.one },
  editing: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingHorizontal: Spacing.three, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two, padding: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, maxHeight: 140, fontSize: 16 },
  send: { borderRadius: Spacing.three, paddingVertical: Spacing.two + 2, paddingHorizontal: Spacing.three },
});

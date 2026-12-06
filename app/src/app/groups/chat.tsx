import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { MessageView } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useChat, type Outgoing } from '@/lib/use-chat';

// The stack header's height on iOS, where the view pads itself above the
// keyboard (Android resizes the window instead).
const HEADER_OFFSET = 100;

type Row = { kind: 'message'; m: MessageView } | { kind: 'outgoing'; o: Outgoing };

const STATUS: Record<Outgoing['state'], string> = {
  sending: 'Sending…',
  sent: 'Sent',
  delayed: 'Delayed: not confirmed yet',
  failed: 'Not sent. Tap to retry.',
};

/** A topic's messages and the composer. */
export default function ChatScreen() {
  const { space, topic = 'general', topicName, name } = useLocalSearchParams<{
    space: string;
    topic?: string;
    topicName?: string;
    name?: string;
  }>();
  const label = topicName ?? topic;
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const theme = useTheme();
  const chat = useChat(session, space, topic);
  const [draft, setDraft] = useState('');
  const [composeError, setComposeError] = useState<string | null>(null);

  // Inverted list: index 0 is at the bottom, so newest first, ours last sent at the very bottom.
  const rows: Row[] = [
    ...[...chat.outgoing].reverse().map((o): Row => ({ kind: 'outgoing', o })),
    ...(chat.messages ?? []).map((m): Row => ({ kind: 'message', m })),
  ];

  const submit = () => {
    const err = chat.send(draft);
    setComposeError(err);
    if (!err) setDraft('');
  };

  const renderRow = ({ item }: { item: Row }) => {
    if (item.kind === 'message') {
      const { m } = item;
      const mine = m.author.did === session?.did;
      const who = mine ? 'You' : m.author.handle ? `@${m.author.handle}` : m.author.did;
      return (
        <View style={[styles.bubble, mine && styles.mine, { backgroundColor: mine ? theme.backgroundSelected : theme.backgroundElement }]}>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            {who}
            {m.author.isMember ? '' : ' (removed)'} · {time(m.sentAt)}
            {m.editedAt ? ' · edited' : ''}
          </ThemedText>
          <ThemedText selectable>{m.text}</ThemedText>
        </View>
      );
    }
    const { o } = item;
    return (
      <Pressable
        onPress={() => chat.retry(o.id)}
        disabled={o.state !== 'failed'}
        accessibilityRole={o.state === 'failed' ? 'button' : undefined}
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
      <Stack.Screen options={{ title: name ? `${name} · #${label}` : `#${label}` }} />
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={HEADER_OFFSET}>
        {chat.messages === null && !chat.error ? (
          <ActivityIndicator style={styles.container} />
        ) : (
          <FlatList
            inverted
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
        <View style={[styles.composer, { borderTopColor: theme.backgroundSelected }]}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder={`Message #${label}`}
            placeholderTextColor={theme.textSecondary}
            multiline
            style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
            accessibilityLabel="Message"
          />
          <Pressable
            onPress={submit}
            disabled={!draft.trim() || !session}
            accessibilityRole="button"
            accessibilityLabel="Send"
            style={[styles.send, { backgroundColor: theme.text, opacity: draft.trim() ? 1 : 0.4 }]}>
            <ThemedText type="smallBold" style={{ color: theme.background }}>
              Send
            </ThemedText>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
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
  empty: { textAlign: 'center', padding: Spacing.four },
  error: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.one },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two, padding: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, maxHeight: 140, fontSize: 16 },
  send: { borderRadius: Spacing.three, paddingVertical: Spacing.two + 2, paddingHorizontal: Spacing.three },
});

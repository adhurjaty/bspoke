import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native';

import { SafeAreaView } from 'react-native-screens/experimental';

import { ActionSheet } from '@/components/action-sheet';
import { Composer, type ComposerHandle } from '@/components/composer';
import { ImageViewer } from '@/components/image-viewer';
import { MessageImages, shownImages, type ShownImage } from '@/components/message-images';
import { useMessageMenu } from '@/components/message-menu';
import { ReactionChips } from '@/components/reactions';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { HeaderMaxFontScale, Spacing } from '@/constants/theme';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { useTheme } from '@/hooks/use-theme';
import { findGroup, getGroups, type MessageView } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { personName } from '@/lib/names';
import { openGroup } from '@/lib/nav';
import { useSession } from '@/lib/session';
import { useChat, type Outgoing } from '@/lib/use-chat';
import { useImageAuth } from '@/lib/use-image-auth';
import { useViewerChoice } from '@/lib/viewer-choices';
import { CLASSIC, viewerOptions } from '@/viewer-host/choices';
import { ViewerChat } from '@/viewer-host/viewer-chat';
import { BUILT_IN_VIEWERS } from '@/viewers/generated/viewers';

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

/** A channel: its header (with the viewer switcher) and the viewer chosen for it. */
export default function ChatScreen() {
  const params = useLocalSearchParams<{
    space: string;
    topic?: string;
    topicName?: string;
    name?: string;
    from?: string; // 'home': opened from the feed, so offer the group screen
    focus?: string; // a message to open at (a push's), in the web viewers
  }>();
  const { space, topic = 'general', from, focus } = params;
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  // The group's owner (who can take messages down), and, when opened from
  // Home or a push, the topic's display name and the group's name.
  const [names, setNames] = useState({ topic: params.topicName, group: params.name });
  const [owner, setOwner] = useState<string | null>(null);
  const [parentSpace, setParentSpace] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!session) return;
    getGroups(session)
      .then(({ groups }) => {
        const g = findGroup(groups, space);
        const t = g?.topics?.find((x) => x.slug === topic);
        setNames((n) => ({ topic: n.topic ?? t?.name, group: n.group ?? g?.name }));
        setOwner(g?.owner ?? null);
        setParentSpace(g?.parent);
      })
      .catch(() => {}); // the slug, no group name and no owner actions will do
  }, [session, space, topic]);
  const label = names.topic ?? topic;
  const name = names.group;
  // Which viewer this channel shows (T9); switched from the header, outside
  // the web view, so a broken viewer can always be swapped.
  const [viewerId, chooseViewer] = useViewerChoice(session, space, topic);
  const [switching, setSwitching] = useState(false);
  const options = viewerOptions(BUILT_IN_VIEWERS);
  const viewer = BUILT_IN_VIEWERS.find((v) => v.id === viewerId);
  const classic = () => <ClassicChat session={session} space={space} topic={topic} label={label} owner={owner} />;
  const header = (text: string, onPress: () => void, hint?: string) => (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityHint={hint} hitSlop={Spacing.two}>
      <ThemedText type="small" themeColor="textSecondary" maxFontSizeMultiplier={HeaderMaxFontScale}>
        {text}
      </ThemedText>
    </Pressable>
  );

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen
        options={{
          title: name ? `${name} · #${label}` : `#${label}`,
          // The chat stays clear of the bars (BARS), so nothing scrolls under them.
          scrollEdgeEffects: { top: 'hidden', bottom: 'hidden' },
          headerRight: () => (
            <View style={styles.headerButtons}>
              {header('View', () => setSwitching(true), 'Chooses how this channel looks')}
              {from === 'home' ? header('Group', () => openGroup(parentSpace ? { space, parent: parentSpace } : { space })) : null}
            </View>
          ),
        }}
      />
      {viewer ? (
        <ViewerChat key={viewer.id} session={session} space={space} topic={topic} label={label} viewer={viewer} focus={focus} renderClassic={classic} />
      ) : (
        classic()
      )}
      <ActionSheet
        title={`How #${label} looks, on all your devices`}
        actions={
          switching
            ? options.map((o) => ({ label: o.name, selected: o.id === (viewer ? viewer.id : CLASSIC), onPress: () => chooseViewer(o.id) }))
            : null
        }
        onClose={() => setSwitching(false)}
      />
    </ThemedView>
  );
}

/** The native chat screen (Classic, kept for 1.3.0 by M11-D4): a topic's messages and the composer. */
function ClassicChat({ session, space, topic, label, owner }: { session: AppSession | null; space: string; topic: string; label: string; owner: string | null }) {
  const theme = useTheme();
  const chat = useChat(session, space, topic);
  // getImage's Authorization header; images wait for it.
  const imageAuth = useImageAuth(session);
  // The images open full screen, and which one.
  const [viewing, setViewing] = useState<{ images: ShownImage[]; index: number } | null>(null);
  const shown = (m: MessageView) => shownImages(m, imageAuth);
  const composer = useRef<ComposerHandle>(null);
  // A message's long-press menu.
  const menu = useMessageMenu({ session, space, owner, chat, composer });
  // Pad by the keyboard's overlap with this view.
  const { ref: container, inset: keyboardInset } = useKeyboardInset();

  // Inverted list: index 0 is at the bottom, so newest first, ours last sent at the very bottom.
  const rows: Row[] = [
    ...[...chat.outgoing].reverse().map((o): Row => ({ kind: 'outgoing', o })),
    ...(chat.messages ?? []).map((m): Row => ({ kind: 'message', m })),
  ];

  // Adds or takes back a reaction; the change shows at once.
  const react = (m: MessageView, emoji: string): string | null => {
    const err = chat.react(m, emoji);
    if (err) Alert.alert('Couldn’t react', err);
    return err;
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
    menu.open(m);
    // menu.open is rebuilt each render; only a new message list matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.messages]);
  useEffect(() => () => clearTimeout(awaiting.current?.timer), []);

  const renderRow = ({ item }: { item: Row }) => {
    if (item.kind === 'message') {
      const { m } = item;
      const mine = m.author.did === session?.did;
      const who = mine ? 'You' : personName(m.author);
      return (
        <View style={[styles.row, mine && styles.mine]}>
        <Pressable
          onLongPress={() => menu.open(m)}
          accessibilityHint={
            (m.images?.length ? 'Double-tap to open full screen. ' : '') +
            (mine ? 'Long-press to react, edit or delete' : 'Long-press to react, report or block')
          }
          // Screen readers read the bubble as one element, so activating it
          // opens its images (a tap on an image does that otherwise).
          accessibilityActions={m.images?.length ? [{ name: 'activate' }] : undefined}
          onAccessibilityAction={(e) => e.nativeEvent.actionName === 'activate' && m.images?.length && setViewing({ images: shown(m), index: 0 })}
          style={[styles.bubble, { backgroundColor: mine ? theme.backgroundSelected : theme.backgroundElement }]}>
          <ThemedText type="small" themeColor="textSecondary">
            {who}
            {m.author.isMember ? '' : ' (removed)'} · {time(m.sentAt)}
            {m.editedAt ? ' · edited' : ''}
          </ThemedText>
          {m.images?.length ? (
            <MessageImages
              images={shown(m)}
              onOpen={(index) => setViewing({ images: shown(m), index })}
              onLongPress={() => menu.open(m)}
            />
          ) : null}
          {m.text ? <ThemedText>{m.text}</ThemedText> : null}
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
        {o.images.length > 0 && (
          <MessageImages
            images={o.images.map((image) => ({
              key: image.uri,
              source: { uri: image.uri },
              mimeType: image.mimeType,
              ratio: image.width && image.height ? image.width / image.height : undefined,
            }))}
          />
        )}
        {o.text ? <ThemedText>{o.text}</ThemedText> : null}
        <ThemedText type="small" themeColor="textSecondary" testID={`status-${o.state}`}>
          {STATUS[o.state]}
          {o.state === 'failed' && o.error ? `\n${o.error}` : ''}
        </ThemedText>
      </Pressable>
    );
  };

  return (
    <ThemedView style={styles.container}>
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
          <Composer ref={composer} label={label} enabled={!!session} send={chat.send} edit={chat.edit} error={chat.error} />
        </View>
      </SafeAreaView>
      <ImageViewer images={viewing?.images ?? []} index={viewing?.index ?? null} onClose={() => setViewing(null)} />
      {menu.element}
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
  headerButtons: { flexDirection: 'row', gap: Spacing.four },
  container: { flex: 1 },
  list: { padding: Spacing.three, gap: Spacing.two },
  row: { maxWidth: '85%', alignSelf: 'flex-start', alignItems: 'flex-start' },
  mine: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  bubble: { borderRadius: Spacing.three, padding: Spacing.two, paddingHorizontal: Spacing.three, gap: Spacing.half },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two, paddingVertical: Spacing.two, paddingHorizontal: Spacing.three },
  empty: { textAlign: 'center', padding: Spacing.four },
});

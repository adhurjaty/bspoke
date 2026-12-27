import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { TextInputWrapper, type PasteEventPayload } from 'expo-paste-input';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { SafeAreaView } from 'react-native-screens/experimental';

import { ActionSheet, type SheetAction } from '@/components/action-sheet';
import { ImageViewer } from '@/components/image-viewer';
import { MessageImages, type ShownImage } from '@/components/message-images';
import { EmojiPicker, QuickReactions, ReactionChips } from '@/components/reactions';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { HeaderMaxFontScale, Spacing } from '@/constants/theme';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { useTheme } from '@/hooks/use-theme';
import { blockAccount, findGroup, getGroups, imageUrl, takedown, type MessageView } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { MAX_IMAGES } from '@/lib/image-format';
import { ratioOf } from '@/lib/image-layout';
import { ImageError, prepare, type Attachment } from '@/lib/images';
import { openGroup } from '@/lib/nav';
import { useSession } from '@/lib/session';
import { useChat, type Outgoing } from '@/lib/use-chat';
import { useImageAuth } from '@/lib/use-image-auth';

// iOS draws the header and tab bar over the screen, and its automatic insets
// land on the wrong edges of an inverted list (it's flipped), so the chat
// pads for both bars itself. Android's native tabs already pad the screen.
const BARS = { top: Platform.OS === 'ios', bottom: Platform.OS === 'ios' };

/** How long a long-press on a just-sent message waits for it to be confirmed. */
const AWAIT_CONFIRM_MS = 5_000;

type Row = { kind: 'message'; m: MessageView } | { kind: 'outgoing'; o: Outgoing };

/** An image in the composer: shown at once, sendable once prepared. */
type Draft = { id: string; preview: string; image?: Attachment };

/** How a message reads in a sheet title or a report: its text, or what it holds. */
function summary(m: { text: string; images?: unknown[] }): string {
  if (m.text) return m.text;
  const n = m.images?.length ?? 0;
  return n === 0 ? '' : n === 1 ? 'Photo' : `${n} photos`;
}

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
  // A message's long-press sheet (quick reactions and actions), and the
  // message the full emoji picker is open for.
  const [sheet, setSheet] = useState<{ m: MessageView; title: string; actions: SheetAction[] } | null>(null);
  const [picking, setPicking] = useState<MessageView | null>(null);
  const label = names.topic ?? topic;
  const name = names.group;
  const theme = useTheme();
  const chat = useChat(session, space, topic);
  const [draft, setDraft] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  // getImage's Authorization header; images wait for it.
  const imageAuth = useImageAuth(session);
  // The images open full screen, and which one.
  const [viewing, setViewing] = useState<{ images: ShownImage[]; index: number } | null>(null);
  // A message's images, loaded through getImage and cached by CID.
  const shown = (m: MessageView): ShownImage[] =>
    (m.images ?? []).map((i) => ({
      key: i.cid,
      mimeType: i.mimeType,
      alt: i.alt,
      ratio: ratioOf(i.aspectRatio),
      source: imageAuth ? { uri: imageUrl(m.uri, i.cid), headers: imageAuth, cacheKey: i.cid } : undefined,
    }));
  const preparing = drafts.some((d) => !d.image);
  const canSend = (draft.trim() !== '' || drafts.length > 0) && !preparing;
  const [composeError, setComposeError] = useState<string | null>(null);
  // The message being edited: the composer saves into it instead of sending.
  const [editing, setEditing] = useState<MessageView | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // Pad by the keyboard's overlap with this view.
  const { ref: container, inset: keyboardInset } = useKeyboardInset();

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
    const err = chat.send(draft, drafts.flatMap((d) => (d.image ? [d.image] : [])));
    setComposeError(err);
    if (!err) {
      setDraft('');
      setDrafts([]);
    }
  };

  // Adds picked or pasted images to the composer (up to MAX_IMAGES), shown
  // at once and prepared (resized, checked) in the background.
  const addImages = (uris: string[]) => {
    const room = MAX_IMAGES - drafts.length;
    if (uris.length > room) setComposeError(`You can send up to ${MAX_IMAGES} photos at once.`);
    else setComposeError(null);
    const added = uris.slice(0, Math.max(room, 0)).map((uri, i): Draft => ({ id: `${Date.now()}-${i}-${uri}`, preview: uri }));
    if (added.length === 0) return;
    setDrafts((ds) => [...ds, ...added]);
    for (const d of added) {
      prepare(d.preview).then(
        (image) => setDrafts((ds) => ds.map((x) => (x.id === d.id ? { ...x, image } : x))),
        (e) => {
          setDrafts((ds) => ds.filter((x) => x.id !== d.id));
          setComposeError(e instanceof ImageError ? e.message : 'Couldn’t add that photo.');
        },
      );
    }
  };

  const pickImages = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: MAX_IMAGES - drafts.length,
      orderedSelection: true,
      // The original file, so a GIF stays a GIF (iOS would otherwise convert it).
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
      quality: 1,
      exif: false,
    });
    if (!result.canceled) addImages(result.assets.map((a) => a.uri));
  };

  // Images pasted (iOS) or inserted by the keyboard (Android); text pastes
  // go into the box as usual.
  const onPaste = (p: PasteEventPayload) => {
    if (p.type === 'images' && !editing) addImages(p.uris);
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
    setSheet({ m, title: `You: ${summary(m).slice(0, 80)}`, actions: list });
  };

  // The actions sheet for someone else's message.
  const others = (m: MessageView) => {
    const who = m.author.handle ? `@${m.author.handle}` : 'this person';
    const list: SheetAction[] = [
      {
        label: 'Report',
        onPress: () =>
          router.push({ pathname: '/report', params: { space, message: m.uri, author: who, text: summary(m).slice(0, 280) } }),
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
    setSheet({ m, title: `${who}: ${summary(m).slice(0, 80)}`, actions: list });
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
              onLongPress={() => (mine ? actions(m) : others(m))}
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
      <Stack.Screen
        options={{
          title: name ? `${name} · #${label}` : `#${label}`,
          // The chat stays clear of the bars (BARS), so nothing scrolls under them.
          scrollEdgeEffects: { top: 'hidden', bottom: 'hidden' },
          headerRight:
            from === 'home'
              ? () => (
                  <Pressable
                    onPress={() => openGroup(parentSpace ? { space, parent: parentSpace } : { space })}
                    accessibilityRole="button"
                    hitSlop={Spacing.two}>
                    <ThemedText type="small" themeColor="textSecondary" maxFontSizeMultiplier={HeaderMaxFontScale}>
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
          {drafts.length > 0 && !editing && (
            <View style={[styles.drafts, { borderTopColor: theme.backgroundSelected }]}>
              {drafts.map((d, i) => (
                <View key={d.id} style={styles.draft}>
                  <Image source={{ uri: d.preview }} style={styles.draftImage} contentFit="cover" accessibilityLabel={`Photo ${i + 1}`} />
                  {!d.image && <ActivityIndicator style={StyleSheet.absoluteFill} />}
                  <Pressable
                    onPress={() => setDrafts((ds) => ds.filter((x) => x.id !== d.id))}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove photo ${i + 1}`}
                    hitSlop={Spacing.one}
                    style={[styles.removeDraft, { backgroundColor: theme.text }]}>
                    <SymbolView name={{ ios: 'xmark', android: 'close' }} size={12} tintColor={theme.background} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}
          <View style={[styles.composer, { borderTopColor: drafts.length > 0 && !editing ? 'transparent' : theme.backgroundSelected }]}>
            {!editing && (
              <Pressable
                onPress={pickImages}
                disabled={!session || drafts.length >= MAX_IMAGES}
                accessibilityRole="button"
                accessibilityLabel="Add photos"
                hitSlop={Spacing.one}
                style={[styles.attach, { opacity: drafts.length >= MAX_IMAGES ? 0.4 : 1 }]}>
                <SymbolView name={{ ios: 'photo.on.rectangle', android: 'photo_library' }} size={24} tintColor={theme.textSecondary} />
              </Pressable>
            )}
            <TextInputWrapper onPaste={onPaste} style={styles.container}>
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
            </TextInputWrapper>
            <Pressable
              onPress={submit}
              disabled={(editing ? !draft.trim() && !editing.images?.length : !canSend) || !session || saving}
              accessibilityRole="button"
              accessibilityLabel={editing ? 'Save' : 'Send'}
              style={[
                styles.send,
                { backgroundColor: theme.text, opacity: (editing ? draft.trim() || editing.images?.length : canSend) && !saving ? 1 : 0.4 },
              ]}>
              <ThemedText type="smallBold" style={{ color: theme.background }}>
                {editing ? 'Save' : 'Send'}
              </ThemedText>
            </Pressable>
          </View>
        </View>
      </SafeAreaView>
      <ImageViewer images={viewing?.images ?? []} index={viewing?.index ?? null} onClose={() => setViewing(null)} />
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
  drafts: { flexDirection: 'row', gap: Spacing.two, paddingHorizontal: Spacing.three, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  draft: { width: 64, height: 64 },
  draftImage: { width: 64, height: 64, borderRadius: Spacing.two },
  removeDraft: { position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  attach: { paddingBottom: Spacing.two, paddingHorizontal: Spacing.half },
  input: { flex: 1, borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, maxHeight: 140, fontSize: 16 },
  send: { borderRadius: Spacing.three, paddingVertical: Spacing.two + 2, paddingHorizontal: Spacing.three },
});

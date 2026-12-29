// M10 S3 spike (throwaway): v2's features in a web viewer. The page in
// src/spike/s3-viewer-html.ts draws a real topic; this host feeds it through
// useChat, fetches its images with service auth, and keeps the picker, the
// full-screen viewer and the long-press sheet native. Dev builds only. Open with
//   social.bspoke://viewer-s3[?group=Book club][&box=rich|plain][&many=20][&composer=native]
// (composer=native: the host's composer under the web view, for keyboard GIFs).
// (many=N repeats the topic's image messages N times, to scroll past many images).
// Logs to Metro as "[s3] …".
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Stack, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, useEffect, useMemo, useRef, useState } from 'react';
import { TextInputWrapper, type PasteEventPayload } from 'expo-paste-input';
import { Alert, PixelRatio, Pressable, StyleSheet, TextInput, useColorScheme, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { ActionSheet } from '@/components/action-sheet';
import { ImageViewer } from '@/components/image-viewer';
import { shownImages, type ShownImage } from '@/components/message-images';
import { QuickReactions } from '@/components/reactions';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { useTheme } from '@/hooks/use-theme';
import { getHome, imageUrl, type MessageView } from '@/lib/api';
import { prepare, type Attachment } from '@/lib/images';
import { MAX_IMAGES } from '@/lib/image-format';
import { personName } from '@/lib/names';
import { useSession } from '@/lib/session';
import { useChat } from '@/lib/use-chat';
import { useImageAuth } from '@/lib/use-image-auth';
import { S3_VIEWER_HTML } from '@/spike/s3-viewer-html';

// The page can't load file:// URIs (opaque origin, no file access), so local
// images (drafts, sends still going) go to it as data URLs, made once each.
const localUrls = new Map<string, string>();
function dataUrlOf(a: Attachment): string {
  let url = localUrls.get(a.uri);
  if (!url) {
    url = `data:${a.mimeType};base64,${new File(a.uri).base64Sync()}`;
    localUrls.set(a.uri, url);
  }
  return url;
}

const log = (what: string, data?: unknown) => console.log(`[s3] ${what}${data === undefined ? '' : ' ' + JSON.stringify(data)}`);

export default function ViewerS3Route() {
  return __DEV__ ? <ViewerS3 /> : null;
}

function ViewerS3() {
  const p = useLocalSearchParams<{ group?: string; box?: string; many?: string; composer?: string }>();
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const [where, setWhere] = useState<{ space: string; topic: string; name: string } | null>(null);
  const group = p.group ?? 'Book club';

  useEffect(() => {
    if (!session) return;
    getHome(session, { limit: 50 }).then(({ feed }) => {
      const item = feed.find((f) => f.group.name === group);
      if (item) setWhere({ space: item.group.space, topic: item.message.topic, name: item.group.name });
      else log('no topic found', { group });
    });
  }, [session, group]);

  if (!where) return <ThemedView style={styles.root} />;
  return <Viewer space={where.space} topic={where.topic} name={where.name} box={p.box ?? 'rich'} many={Number(p.many ?? 1)} native={p.composer === 'native'} />;
}

function Viewer({ space, topic, name, box, many, native }: { space: string; topic: string; name: string; box: string; many: number; native: boolean }) {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const me = session?.did ?? '';
  const chat = useChat(session, space, topic);
  const auth = useImageAuth(session);
  const theme = useTheme();
  const dark = useColorScheme() === 'dark';
  const reduceMotion = useReduceMotion();
  const web = useRef<ComponentRef<typeof WebView>>(null);
  const { ref: container, inset } = useKeyboardInset();
  const [ready, setReady] = useState(false);
  const [drafts, setDrafts] = useState<Attachment[]>([]);
  const [viewing, setViewing] = useState<{ images: ShownImage[]; index: number } | null>(null);
  const [sheet, setSheet] = useState<MessageView | null>(null);
  const t0 = useRef(0);
  const [text, setText] = useState('');
  // Open timing starts at mount.
  useEffect(() => {
    t0.current = Date.now();
  }, []);

  const send = (m: object) => web.current?.injectJavaScript(`window.__host(${JSON.stringify(m)});true;`);

  // The rows the page draws, newest first: pending sends, then the topic.
  const rows = useMemo(() => {
    const all = chat.messages ?? [];
    const extra: MessageView[] = [];
    for (let k = 1; k < many; k++) for (const m of all) if (m.images?.length) extra.push({ ...m, uri: `${m.uri}#copy${k}` });
    const pending = [...chat.outgoing].reverse().map((o) => ({
      uri: o.uri,
      name: 'You',
      when: new Date(o.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      mine: true,
      pending: o.state,
      text: o.text,
      images: o.images.map((a, i) => ({ cid: `local-${o.id}-${i}`, mimeType: a.mimeType, aspectRatio: { width: a.width, height: a.height }, local: dataUrlOf(a) })),
      reactions: [],
    }));
    return [
      ...pending,
      ...[...all, ...extra].map((m) => ({
        uri: m.uri,
        name: personName(m.author),
        when: new Date(m.sentAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
        mine: m.author.did === me,
        text: m.text,
        images: m.images ?? [],
        reactions: (m.reactions ?? []).map((r) => ({ emoji: r.emoji, count: r.count, mine: r.reactors.some((x) => x.did === me) })),
      })),
    ];
  }, [chat.messages, chat.outgoing, many, me]);

  useEffect(() => {
    if (!ready) return;
    send({ t: 'rows', rows });
    if (t0.current && chat.messages) {
      log('first rows sent', { ms: Date.now() - t0.current, rows: rows.length });
      t0.current = 0;
    }
  }, [ready, rows, chat.messages]);

  // Reduce Motion is known late (and can change): the page redraws its GIFs.
  useEffect(() => {
    if (!ready) return;
    send({ t: 'motion', reduceMotion });
    log('reduce motion', { reduceMotion });
  }, [ready, reduceMotion]);

  useEffect(() => {
    if (!ready) return;
    send({ t: 'attached', previews: drafts.map(dataUrlOf) });
  }, [ready, drafts]);

  const message = (uri: string) => chat.messages?.find((m) => m.uri === uri.split('#')[0]);

  // A data URL for an image the page asked for: fetched with service auth
  // here; the page never sees the token.
  const fetchImage = async (uri: string, cid: string) => {
    const started = Date.now();
    if (!auth) return send({ t: 'image', cid, error: 'no token yet' });
    try {
      const res = await fetch(imageUrl(uri.split('#')[0], cid), { headers: auth });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const fetched = Date.now();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('read failed'));
        r.readAsDataURL(blob);
      });
      const encoded = Date.now();
      send({ t: 'image', cid, dataUrl });
      log('image sent', { cid: cid.slice(-8), kb: Math.round(blob.size / 1024), fetchMs: fetched - started, encodeMs: encoded - fetched, injectMs: Date.now() - encoded });
    } catch (e) {
      send({ t: 'image', cid, error: String(e) });
    }
  };

  // Images from the page (keyboard GIFs, pastes): written to a file, then the
  // same preparing as the native composer.
  const attachDataUrl = async (dataUrl: string, mime: string, how: string) => {
    const comma = dataUrl.indexOf(',');
    const bytes = Uint8Array.from(atob(dataUrl.slice(comma + 1)), (c) => c.charCodeAt(0));
    const ext = mime === 'image/gif' ? 'gif' : mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    const file = new File(Paths.cache, `s3-${Date.now()}.${ext}`);
    file.write(bytes);
    try {
      const a = await prepare(file.uri);
      log('attached from the page', { how, mime: a.mimeType, kb: Math.round(a.size / 1024), w: a.width, h: a.height });
      setDrafts((ds) => [...ds, a].slice(0, MAX_IMAGES));
    } catch (e) {
      log('attach failed', { how, error: String(e) });
    }
  };

  const pick = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: MAX_IMAGES - drafts.length,
      orderedSelection: true,
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
      quality: 1,
      exif: false,
    });
    if (result.canceled) return;
    const prepared = await Promise.all(result.assets.map((a) => prepare(a.uri)));
    setDrafts((ds) => [...ds, ...prepared].slice(0, MAX_IMAGES));
  };

  // The host's composer (composer=native): keyboard GIFs and pastes arrive
  // through expo-paste-input, as in the native chat screen.
  const onPaste = async (pe: PasteEventPayload) => {
    if (pe.type !== 'images') return;
    log('native composer got images', { n: pe.uris.length });
    for (const uri of pe.uris) {
      try {
        const a = await prepare(uri);
        log('attached from the keyboard', { mime: a.mimeType, kb: Math.round(a.size / 1024), w: a.width, h: a.height });
        setDrafts((ds) => [...ds, a].slice(0, MAX_IMAGES));
      } catch (err) {
        log('attach failed', { error: String(err) });
      }
    }
  };
  const sendNative = () => {
    const err = chat.send(text, drafts);
    log('send (native composer)', { text: text.slice(0, 20), images: drafts.length, err });
    if (err) Alert.alert('Couldn’t send', err);
    else {
      setDrafts([]);
      setText('');
    }
  };

  const onMessage = (e: WebViewMessageEvent) => {
    const m = JSON.parse(e.nativeEvent.data) as { t: string; [k: string]: unknown };
    switch (m.t) {
      case 'ready':
        send({
          t: 'init',
          me,
          box,
          composer: native ? 'native' : 'web',
          reduceMotion,
          fontScale: PixelRatio.getFontScale(),
          theme: { bg: theme.background, fg: theme.text, el: theme.backgroundElement, sel: theme.backgroundSelected, muted: theme.textSecondary },
        });
        setReady(true);
        log('viewer ready', { ms: Date.now() - t0.current, dark, reduceMotion, box });
        return;
      case 'image':
        fetchImage(String(m.uri), String(m.cid));
        return;
      case 'open': {
        const msg = message(String(m.uri));
        if (msg) setViewing({ images: shownImages(msg, auth), index: Number(m.index) });
        log('open full screen', { index: m.index });
        return;
      }
      case 'menu': {
        const msg = message(String(m.uri));
        if (msg) setSheet(msg);
        return;
      }
      case 'react': {
        const msg = message(String(m.uri));
        if (msg) {
          const err = chat.react(msg, String(m.emoji));
          log('react from chip', { emoji: m.emoji, err });
        }
        return;
      }
      case 'pick':
        pick();
        return;
      case 'attach':
        log('page attached', { how: m.how, mime: m.mime, size: m.size });
        attachDataUrl(String(m.dataUrl), String(m.mime), String(m.how));
        return;
      case 'send': {
        const err = chat.send(String(m.text ?? ''), drafts);
        log('send', { text: String(m.text ?? '').slice(0, 20), images: drafts.length, err });
        if (err) Alert.alert('Couldn’t send', err);
        else setDrafts([]);
        return;
      }
      case 'older':
        chat.loadOlder();
        return;
      default:
        log(m.t, m);
    }
  };

  return (
    <ThemedView style={styles.root}>
      <Stack.Screen options={{ title: `S3: ${name}` }} />
      <View ref={container} style={[styles.root, { paddingBottom: inset }]}>
        <WebView
          ref={web}
          style={styles.root}
          source={{ html: S3_VIEWER_HTML }}
          originWhitelist={['*']}
          onShouldStartLoadWithRequest={(r) => r.url === 'about:blank' || r.url.startsWith('data:')}
          onMessage={onMessage}
          incognito
          setSupportMultipleWindows={false}
          keyboardDisplayRequiresUserAction={false}
          hideKeyboardAccessoryView
        />
        {native ? (
          <View style={styles.composer}>
            <Pressable onPress={pick} style={[styles.button, { backgroundColor: theme.backgroundSelected }]} accessibilityLabel="Add photos">
              <ThemedText>＋</ThemedText>
            </Pressable>
            <TextInputWrapper onPaste={onPaste} style={styles.root}>
              <TextInput
                value={text}
                onChangeText={setText}
                placeholder="Message (native box)"
                placeholderTextColor={theme.textSecondary}
                multiline
                style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
              />
            </TextInputWrapper>
            <Pressable onPress={sendNative} style={[styles.button, { backgroundColor: theme.backgroundSelected }]}>
              <ThemedText>Send</ThemedText>
            </Pressable>
          </View>
        ) : null}
      </View>
      {drafts.length ? (
        <ThemedText type="small" style={styles.note}>
          {drafts.length} photo{drafts.length > 1 ? 's' : ''} attached
        </ThemedText>
      ) : null}
      <ImageViewer images={viewing?.images ?? []} index={viewing?.index ?? null} onClose={() => setViewing(null)} />
      <ActionSheet
        title={sheet ? personName(sheet.author) : undefined}
        header={
          sheet && (
            <QuickReactions
              m={sheet}
              me={me}
              onPick={(emoji) => {
                const m = sheet;
                setSheet(null);
                const err = chat.react(m, emoji);
                log('react from sheet', { emoji, err });
              }}
              onMore={() => setSheet(null)}
            />
          )
        }
        actions={sheet ? [] : null}
        onClose={() => setSheet(null)}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  note: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.two },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two, padding: Spacing.two },
  input: { borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, maxHeight: 120 },
  button: { borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two },
});

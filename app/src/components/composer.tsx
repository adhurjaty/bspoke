// The composer (M11 T3, lifted out of chat.tsx): text, the photo picker,
// keyboard GIFs and pastes, the draft row, the error line, Send, and editing
// one of your messages. The chat screen and the viewer host both put it under
// their message list; it belongs to the host (M10-D1), whatever viewer draws
// the channel.

import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { TextInputWrapper, type PasteEventPayload } from 'expo-paste-input';
import { SymbolView } from 'expo-symbols';
import { forwardRef, useImperativeHandle, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View, type LayoutChangeEvent } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { MessageView } from '@/lib/api';
import { MAX_IMAGES } from '@/lib/image-format';
import { ImageError, prepare, type Attachment } from '@/lib/images';

/** An image in the composer: shown at once, sendable once prepared. */
type Draft = { id: string; preview: string; image?: Attachment };

export type ComposerHandle = {
  focus: () => void;
  /** Replaces the text (a viewer's composer.setDraft). Not while editing. */
  setDraft: (text: string) => void;
  /** Edits one of your messages: the composer saves into it instead of sending. */
  startEditing: (m: MessageView) => void;
  /** Stops editing, if it's this message (or any, without one). */
  stopEditing: (uri?: string) => void;
};

type Props = {
  /** In the placeholder: "Message #general". */
  label: string;
  /** False while signed out: nothing can be sent. */
  enabled: boolean;
  /** Sends text and prepared images; returns an error to show instead, or null. */
  send: (text: string, images: Attachment[]) => string | null;
  /** Saves an edit; resolves to an error to show, or null. */
  edit: (m: MessageView, text: string) => Promise<string | null>;
  /** The screen's own error (loading failed), shown when the composer has none. */
  error?: string | null;
  /** The composer's height, including the draft and editing rows and the error line. */
  onHeight?: (height: number) => void;
};

export const Composer = forwardRef<ComposerHandle, Props>(function Composer({ label, enabled, send, edit, error, onHeight }, ref) {
  const theme = useTheme();
  const [draft, setDraft] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [composeError, setComposeError] = useState<string | null>(null);
  const [editing, setEditing] = useState<MessageView | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const preparing = drafts.some((d) => !d.image);
  const canSend = (draft.trim() !== '' || drafts.length > 0) && !preparing;

  const stopEditing = () => {
    setEditing(null);
    setDraft('');
    setComposeError(null);
  };

  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    setDraft: (text) => {
      if (!editing) setDraft(text);
    },
    startEditing: (m) => {
      setEditing(m);
      setDraft(m.text);
      setComposeError(null);
      // After the sheet that started it has closed, or the focus goes nowhere.
      setTimeout(() => input.current?.focus(), 250);
    },
    stopEditing: (uri) => {
      if (!uri || editing?.uri === uri) stopEditing();
    },
  }));

  const submit = async () => {
    if (editing) {
      setSaving(true);
      const err = await edit(editing, draft);
      setSaving(false);
      setComposeError(err);
      if (!err) stopEditing();
      return;
    }
    const err = send(draft, drafts.flatMap((d) => (d.image ? [d.image] : [])));
    setComposeError(err);
    if (!err) {
      setDraft('');
      setDrafts([]);
    }
  };

  // Adds picked or pasted images (up to MAX_IMAGES), shown at once and
  // prepared (resized, checked) in the background.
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

  const shownError = composeError ?? error;
  const savable = editing ? draft.trim() !== '' || !!editing.images?.length : canSend;

  return (
    <View onLayout={(e: LayoutChangeEvent) => onHeight?.(e.nativeEvent.layout.height)}>
      {shownError ? (
        <ThemedText type="small" style={styles.error}>
          {shownError}
        </ThemedText>
      ) : null}
      {editing && (
        <View style={[styles.editing, { borderTopColor: theme.backgroundSelected }]}>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.grow}>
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
            disabled={!enabled || drafts.length >= MAX_IMAGES}
            accessibilityRole="button"
            accessibilityLabel="Add photos"
            hitSlop={Spacing.one}
            style={[styles.attach, { opacity: drafts.length >= MAX_IMAGES ? 0.4 : 1 }]}>
            <SymbolView name={{ ios: 'photo.on.rectangle', android: 'photo_library' }} size={24} tintColor={theme.textSecondary} />
          </Pressable>
        )}
        <TextInputWrapper onPaste={onPaste} style={styles.grow}>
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
          disabled={!savable || !enabled || saving}
          accessibilityRole="button"
          accessibilityLabel={editing ? 'Save' : 'Send'}
          style={[styles.send, { backgroundColor: theme.text, opacity: savable && !saving ? 1 : 0.4 }]}>
          <ThemedText type="smallBold" style={{ color: theme.background }}>
            {editing ? 'Save' : 'Send'}
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  grow: { flex: 1 },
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

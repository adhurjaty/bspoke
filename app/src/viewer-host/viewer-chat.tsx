// A channel drawn by a web viewer (M11): the viewer, with its fallback chain,
// above the host's composer (M10-D1). The viewer's area ends above the
// composer and the keyboard; their heights reach the viewer as `layout`
// events. A viewer's menu.open opens the host's message menu. T11 routes
// channels to this screen.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-screens/experimental';

import { Composer, type ComposerHandle } from '@/components/composer';
import { ImageViewer } from '@/components/image-viewer';
import { shownImages, type ShownImage } from '@/components/message-images';
import { useMessageMenu } from '@/components/message-menu';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { findGroup, getGroups, type MessageView } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { useImageAuth } from '@/lib/use-image-auth';
import type { BuiltInViewer } from '@/viewers/generated/viewers';

import { useViewerBridge } from './use-viewer-bridge';
import type { DeathReason } from './viewer-host';
import { ViewerWithFallback } from './viewer-with-fallback';

// As in chat.tsx: iOS draws the bars over the screen, Android pads for them.
const BARS = { top: Platform.OS === 'ios', bottom: Platform.OS === 'ios' };

type Props = {
  session: AppSession | null;
  space: string;
  topic: string;
  /** The topic's name, for the composer's placeholder. */
  label: string;
  viewer: BuiltInViewer;
  renderClassic: () => ReactNode;
  onFallback?: (from: string, reason: DeathReason, detail: string) => void;
  /** A message to open at (the viewer scrolls to it). */
  focus?: string;
  /** Dev only: sees every request. */
  onRequestSeen?: (method: string) => void;
  /** Dev only: a new value reloads the viewer (not the chat). */
  reloadKey?: number;
};

export function ViewerChat({ session, space, topic, label, viewer, renderClassic, onFallback, onRequestSeen, reloadKey, focus }: Props) {
  const imageAuth = useImageAuth(session);
  const composer = useRef<ComposerHandle>(null);
  const [composerShown, setComposerShown] = useState(true);
  const [composerHeight, setComposerHeight] = useState(0);
  const { ref: container, inset: keyboardInset } = useKeyboardInset();
  const [viewing, setViewing] = useState<{ images: ShownImage[]; index: number } | null>(null);
  // The group's owner, who gets Take down in the menu.
  const [owner, setOwner] = useState<string | null>(null);
  useEffect(() => {
    if (!session) return;
    getGroups(session)
      .then(({ groups }) => setOwner(findGroup(groups, space)?.owner ?? null))
      .catch(() => {}); // no owner actions, then
  }, [session, space]);
  // Set once the bridge (and its chat) exist, below.
  const openMenu = useRef<(m: MessageView) => void>(() => {});

  const layout = useMemo(
    () => ({ composerHeight: composerShown ? Math.round(composerHeight) : 0, keyboardHeight: Math.round(keyboardInset) }),
    [composerShown, composerHeight, keyboardInset],
  );

  const { onRequest, host, chat, removed } = useViewerBridge(
    session,
    space,
    topic,
    {
      composer: {
        focus: () => composer.current?.focus(),
        setDraft: (text) => composer.current?.setDraft(text),
        setVisible: setComposerShown,
      },
      openImages: (m, images, index) => {
        const all = shownImages(m, imageAuth);
        const shown = images.map((i) => all.find((a) => a.key === i.cid)).filter((a): a is ShownImage => !!a);
        if (shown.length) setViewing({ images: shown, index: Math.min(index, shown.length - 1) });
      },
      openMenu: (m) => openMenu.current(m),
    },
    layout,
    focus,
  );
  const menu = useMessageMenu({ session, space, owner, chat, composer, onRemoved: removed });
  useEffect(() => {
    openMenu.current = menu.open;
  });

  return (
    <SafeAreaView edges={BARS} style={styles.root}>
      <View ref={container} style={[styles.root, { paddingBottom: keyboardInset }]}>
        <ViewerWithFallback
          key={reloadKey}
          ref={host}
          viewer={viewer}
          onRequest={(method, params) => {
            onRequestSeen?.(method);
            return onRequest(method, params);
          }}
          onFallback={onFallback}
          renderClassic={renderClassic}
        />
        {/* Hidden, not removed, so a viewer hiding it doesn't lose the draft. */}
        <View style={composerShown ? null : styles.hidden}>
          <Composer ref={composer} label={label} enabled={!!session} send={chat.send} edit={chat.edit} error={chat.error} onHeight={setComposerHeight} />
        </View>
      </View>
      <ImageViewer images={viewing?.images ?? []} index={viewing?.index ?? null} onClose={() => setViewing(null)} />
      {menu.element}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  hidden: { display: 'none' },
});

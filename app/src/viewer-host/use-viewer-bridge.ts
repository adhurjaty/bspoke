// M11 T2: the bridge on a real channel. Runs use-chat for the channel, answers
// the viewer from it (bridge.ts) and pushes its changes as events once the
// viewer is ready. The screen supplies the host UI the API opens (the
// composer, the image viewer, the menu).

import type { BlobView, Layout, PendingSend, Theme } from '@bspoke/viewer-api';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Linking, PixelRatio } from 'react-native';

import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { findGroup, getGroups, getMembers, getMessages, type Group, type MessageView } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { messageImageDataUrl } from '@/lib/blob-cache';
import { useChat, type Chat } from '@/lib/use-chat';

import { createBridge, MESSAGE, recordEvents, sendEvents, toPendingSend, type Bridge, type BridgeEvent } from './bridge';
import type { RequestHandler, ViewerHostHandle } from './viewer-host';

export type HostUi = {
  composer: { focus: () => void; setDraft: (text: string) => void; setVisible: (visible: boolean) => void };
  openImages: (m: MessageView, images: BlobView[], index: number) => void;
  openMenu: (m: MessageView) => void;
};

const log = (what: string, data?: unknown) => {
  if (__DEV__) console.log(`[bridge] ${what}${data === undefined ? '' : ' ' + JSON.stringify(data)}`);
};

/** The app's theme as the API describes it. */
export function useViewerTheme(): Theme {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const fontScale = PixelRatio.getFontScale();
  return useMemo(() => {
    const c = Colors[scheme];
    return {
      scheme,
      fontScale,
      colors: {
        text: c.text,
        textSecondary: c.textSecondary,
        background: c.background,
        backgroundElement: c.backgroundElement,
        backgroundSelected: c.backgroundSelected,
        accent: c.accent,
        accentSoft: c.accentSoft,
        accentBorder: c.accentBorder,
        danger: c.danger,
      },
    };
  }, [scheme, fontScale]);
}

export function useReduceMotion(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => live && setOn(v));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setOn);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return on;
}

/** Asks before leaving the app, as M10-D1 promises viewers' users. */
export function confirmLink(url: string): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert('Open this link?', url, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      {
        text: 'Open',
        onPress: () =>
          Linking.openURL(url).then(
            () => resolve(true),
            () => resolve(false),
          ),
      },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );
}

const NO_LAYOUT: Layout = { composerHeight: 0, keyboardHeight: 0 };

export function useViewerBridge(
  session: AppSession | null,
  space: string,
  topic: string,
  ui: HostUi,
  layout: Layout = NO_LAYOUT,
): {
  onRequest: RequestHandler;
  host: React.RefObject<ViewerHostHandle | null>;
  chat: Chat;
  /** After a block or takedown: tells the viewer those records are gone, older pages' included. */
  removed: (match: (m: MessageView) => boolean) => void;
} {
  const chat = useChat(session, space, topic);
  const theme = useViewerTheme();
  const reduceMotion = useReduceMotion();
  const host = useRef<ViewerHostHandle | null>(null);

  // The latest of everything, for the bridge's getters.
  const latest = useRef({ chat, theme, reduceMotion, layout, ui });
  useEffect(() => {
    latest.current = { chat, theme, reduceMotion, layout, ui };
  });

  // What the viewer was last told; events are the difference.
  const told = useRef<{ messages: MessageView[] | null; pending: PendingSend[]; online: boolean; theme: Theme; reduceMotion: boolean; layout: Layout } | null>(null);

  const groupRef = useRef<Promise<Group> | null>(null);
  // Made on the first request (not during render), and again if the channel changes.
  const bridgeRef = useRef<{ key: string; bridge: Bridge } | null>(null);

  function make(session: AppSession): Bridge {
    groupRef.current = null;
    const group = () => {
      groupRef.current ??= getGroups(session).then(({ groups }) => {
        const g = findGroup(groups, space);
        if (!g) throw new Error('not in this group');
        return g;
      });
      groupRef.current.catch(() => (groupRef.current = null)); // try again next time
      return groupRef.current;
    };
    return createBridge({
      me: session.did,
      space,
      topic,
      messages: () => latest.current.chat.messages,
      outgoing: () => latest.current.chat.outgoing,
      online: () => !latest.current.chat.offline,
      theme: () => latest.current.theme,
      reduceMotion: () => latest.current.reduceMotion,
      layout: () => latest.current.layout,
      group,
      members: async () => (await getMembers(session, space)).members,
      fetchMessages: (p) => getMessages(session, { space, ...p }),
      react: (m, emoji) => latest.current.chat.react(m, emoji),
      retry: (id) => latest.current.chat.retry(id),
      discard: (id) => latest.current.chat.discard(id),
      composer: {
        focus: () => latest.current.ui.composer.focus(),
        setDraft: (text) => latest.current.ui.composer.setDraft(text),
        setVisible: (visible) => latest.current.ui.composer.setVisible(visible),
      },
      openImages: (m, images, index) => latest.current.ui.openImages(m, images, index),
      blob: (m, cid, mimeType) => messageImageDataUrl(session, m.uri, cid, mimeType),
      openMenu: (m) => latest.current.ui.openMenu(m),
      openLink: confirmLink,
      log: (level, message) => {
        if (__DEV__) console.log(`[viewer ${level}] ${message}`);
      },
      onReady: () => {
        const { chat: c, theme: t, reduceMotion: r, layout: l } = latest.current;
        told.current = { messages: c.messages, pending: c.outgoing.map((o) => toPendingSend(o, topic)), online: !c.offline, theme: t, reduceMotion: r, layout: l };
      },
    });
  }

  const onRequest = useCallback<RequestHandler>(
    (method, params) => {
      if (!session) throw new Error('signed out');
      const key = `${session.did} ${space} ${topic}`;
      if (bridgeRef.current?.key !== key) bridgeRef.current = { key, bridge: make(session) };
      return bridgeRef.current.bridge.handle(method, params);
    },
    // make reads only refs and these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, space, topic],
  );


  // Changes since the viewer was last told, as events.
  const pending = useMemo(() => chat.outgoing.map((o) => toPendingSend(o, topic)), [chat.outgoing, topic]);
  const online = !chat.offline;
  useEffect(() => {
    const was = told.current;
    if (!was || !session) return;
    const events: BridgeEvent[] = [];
    if (chat.messages) {
      // The first load after ready is the viewer's to list, not news.
      if (was.messages) events.push(...recordEvents(was.messages, chat.messages, session.did));
      was.messages = chat.messages;
    }
    events.push(...sendEvents(was.pending, pending));
    was.pending = pending;
    if (was.online !== online) events.push({ event: 'online', data: { online } });
    was.online = online;
    if (was.theme !== theme) events.push({ event: 'theme', data: theme });
    was.theme = theme;
    if (was.reduceMotion !== reduceMotion) events.push({ event: 'reduceMotion', data: { reduceMotion } });
    was.reduceMotion = reduceMotion;
    if (was.layout.composerHeight !== layout.composerHeight || was.layout.keyboardHeight !== layout.keyboardHeight) events.push({ event: 'layout', data: layout });
    was.layout = layout;
    for (const e of events) {
      log('event', e.event === 'layout' || e.event === 'online' ? e : e.event === 'send' ? { event: e.event, state: e.data.state } : { event: e.event });
      host.current?.emit(e.event, e.data as never);
    }
  }, [chat.messages, pending, online, theme, reduceMotion, layout, session]);

  const removed = useCallback((match: (m: MessageView) => boolean) => {
    for (const uri of bridgeRef.current?.bridge.forget(match) ?? []) {
      host.current?.emit('record', { op: 'delete', uri, collection: MESSAGE });
    }
  }, []);

  return { onRequest, host, chat, removed };
}

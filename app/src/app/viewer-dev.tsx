// M11 T1, dev builds only: the viewer host with its fallback chain, before the
// bridge (T2) and the real default viewer (T6) exist.
//   social.bspoke://viewer-dev                 the built-in default viewer
//   social.bspoke://viewer-dev?viewer=hang     a viewer that stops answering after 2 s
//   social.bspoke://viewer-dev?viewer=crash    a viewer that eats memory after 2 s
//   social.bspoke://viewer-dev?viewer=loadloop a viewer that loops before it finishes loading
// &broken=both makes the default fail the same way, to reach Classic.
// M11 T2, the bridge on a real channel (signed in, a member):
//   social.bspoke://viewer-dev?viewer=example&space=<space>&topic=<slug>
//   (or group=<name> instead of space=)
// runs viewer-api/examples/chat.ts, with a stand-in for the composer (T3).
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Alert, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-screens/experimental';

import { ImageViewer } from '@/components/image-viewer';
import { shownImages, type ShownImage } from '@/components/message-images';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getGroups, type MessageView } from '@/lib/api';
import { useImageAuth } from '@/lib/use-image-auth';
import { useSession } from '@/lib/session';
import { useViewerBridge } from '@/viewer-host/use-viewer-bridge';
import { ViewerApiError } from '@/viewer-host/viewer-host';
import { DEFAULT_VIEWER, ViewerWithFallback } from '@/viewer-host/viewer-with-fallback';
import { EXAMPLE_CHAT_HTML } from '@/viewers/generated/example-chat';
import type { BuiltInViewer } from '@/viewers/generated/viewers';

const BROKEN: Record<string, string> = {
  // Probes for document shapes.
  frag: `<title>Fragment</title><p>fragment probe</p><script>bspoke.ready().catch(function(e){document.body.append(' answered ' + e.error)})</script>`,
  doc: `<!doctype html><html><head><meta charset="utf-8"><title>Doc</title><style>p{color:#c00}</style></head><body><p>document probe</p><script>bspoke.ready().catch(function(e){document.body.append(' answered ' + e.error)})</script></body></html>`,
  loadloop: `<title>Loops while loading</title><script>for(;;){}</script><p>never shown</p>`,
  hang: `<title>Hanging viewer</title><p>Stops answering in 2 s…</p><script>setTimeout(function(){for(;;){}},2000)</script>`,
  crash: `<title>Crashing viewer</title><p>Eats memory in 2 s…</p><script>setTimeout(function(){var a=[];for(;;){a.push(new Array(1e6).fill(Math.random()))}},2000)</script>`,
};

export default function ViewerDevRoute() {
  const { run, viewer, space, group } = useLocalSearchParams<{ run?: string; viewer?: string; space?: string; group?: string }>();
  if (!__DEV__) return null;
  if (viewer === 'example' && (space || group)) return <BridgeDev key={`${space ?? group}-${run}`} />;
  return <ViewerDev key={`${viewer}-${run}`} />;
}

const log = (what: string, data?: unknown) => console.log(`[viewer-dev] ${what}${data === undefined ? '' : ' ' + JSON.stringify(data)}`);

function ViewerDev() {
  const p = useLocalSearchParams<{ viewer?: string; broken?: string }>();
  const chosen = useMemo<BuiltInViewer>(() => {
    const html = p.viewer ? BROKEN[p.viewer] : undefined;
    return html ? { id: p.viewer!, name: p.viewer === 'hang' ? 'Hanging viewer' : p.viewer === 'crash' ? 'Crashing viewer' : p.viewer!, html } : DEFAULT_VIEWER;
  }, [p.viewer]);
  // With broken=both, the "default" fails too (only here; the real default is untouched).
  const brokenDefault = p.broken === 'both' && p.viewer ? BROKEN[p.viewer] : undefined;
  return (
    <ThemedView style={styles.root}>
      <Stack.Screen options={{ title: 'Viewer host (dev)' }} />
      {/* Clear of the bars, as the chat screen is (iOS draws under a transparent header). */}
      <SafeAreaView edges={{ top: Platform.OS === 'ios', bottom: Platform.OS === 'ios' }} style={styles.root}>
      <ViewerWithFallback
        viewer={chosen}
        defaultOverride={brokenDefault ? { ...DEFAULT_VIEWER, html: brokenDefault } : undefined}
        onRequest={(method) => {
          log('request', { method });
          throw new ViewerApiError('Unsupported', 'The bridge comes in T2');
        }}
        onFallback={(from, reason, detail) => log('fallback', { from, reason, detail })}
        renderClassic={() => (
          <View style={styles.classic}>
            <ThemedText type="subtitle">Classic</ThemedText>
            <ThemedText>The native chat screen would be here.</ThemedText>
          </View>
        )}
      />
      </SafeAreaView>
    </ThemedView>
  );
}

const EXAMPLE: BuiltInViewer = { id: 'example', name: 'The example viewer', html: EXAMPLE_CHAT_HTML };

/** viewer-api's example on a real channel, through the bridge. */
function BridgeDev() {
  const p = useLocalSearchParams<{ space?: string; group?: string; topic?: string }>();
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const [space, setSpace] = useState(p.space ?? null);
  useEffect(() => {
    if (space || !session || !p.group) return;
    getGroups(session).then(({ groups }) => {
      const all = groups.flatMap((g) => [g, ...(g.subgroups ?? [])]);
      const g = all.find((x) => x.name.toLowerCase() === p.group!.toLowerCase());
      log('group', { name: p.group, found: !!g, groups: all.map((x) => x.name) });
      if (g) setSpace(g.space);
    });
  }, [space, session, p.group]);
  return space ? <BridgeChannel space={space} topic={p.topic ?? 'general'} /> : null;
}

function BridgeChannel({ space, topic }: { space: string; topic: string }) {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const theme = useTheme();
  const imageAuth = useImageAuth(session);
  const [draft, setDraft] = useState('');
  const [composerShown, setComposerShown] = useState(true);
  const [viewing, setViewing] = useState<{ images: ShownImage[]; index: number } | null>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const { onRequest, host, chat } = useViewerBridge(session, space, topic, {
    composer: {
      focus: () => input.current?.focus(),
      setDraft,
      setVisible: setComposerShown,
    },
    openImages: (m, images, index) => {
      const all = shownImages(m, imageAuth);
      const shown = images.map((i) => all.find((a) => a.key === i.cid)).filter((a): a is ShownImage => !!a);
      setViewing({ images: shown, index: Math.min(index, shown.length - 1) });
    },
    // The real sheet comes in T5.
    openMenu: (m: MessageView) =>
      Alert.alert('Menu (T5 brings the real one)', m.text.slice(0, 200), [
        { text: '👍', onPress: () => chat.react(m, '👍') },
        { text: 'Close', style: 'cancel' },
      ]),
  });
  return (
    <ThemedView style={styles.root}>
      <Stack.Screen options={{ title: `Bridge (dev): ${topic}` }} />
      <SafeAreaView edges={{ top: Platform.OS === 'ios', bottom: Platform.OS === 'ios' }} style={styles.root}>
        <ViewerWithFallback
          ref={host}
          viewer={EXAMPLE}
          onRequest={(method, params) => {
            log('request', { method });
            return onRequest(method, params);
          }}
          onFallback={(from, reason, detail) => log('fallback', { from, reason, detail })}
          renderClassic={() => <ThemedText style={styles.classic}>Classic</ThemedText>}
        />
        {composerShown ? (
          <View style={[styles.composer, { borderTopColor: theme.backgroundSelected }]}>
            <TextInput
              ref={input}
              value={draft}
              onChangeText={setDraft}
              placeholder="Message (stand-in composer)"
              placeholderTextColor={theme.textSecondary}
              style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
            />
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                const err = chat.send(draft);
                if (err) Alert.alert(err);
                else setDraft('');
              }}
              style={styles.send}>
              <ThemedText type="link">Send</ThemedText>
            </Pressable>
          </View>
        ) : null}
      </SafeAreaView>
      <ImageViewer images={viewing?.images ?? []} index={viewing?.index ?? null} onClose={() => setViewing(null)} />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  composer: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, padding: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, borderRadius: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two },
  send: { paddingHorizontal: Spacing.two },
  classic: { flex: 1, padding: Spacing.four, gap: Spacing.two },
});

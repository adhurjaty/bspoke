// M11 T1, dev builds only: the viewer host with its fallback chain, before the
// bridge (T2) and the real default viewer (T6) exist.
//   social.bspoke://viewer-dev                 the built-in default viewer
//   social.bspoke://viewer-dev?viewer=hang     a viewer that stops answering after 2 s
//   social.bspoke://viewer-dev?viewer=crash    a viewer that eats memory after 2 s
//   social.bspoke://viewer-dev?viewer=loadloop a viewer that loops before it finishes loading
// &broken=both makes the default fail the same way, to reach Classic.
import { Stack, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-screens/experimental';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { ViewerApiError } from '@/viewer-host/viewer-host';
import { DEFAULT_VIEWER, ViewerWithFallback } from '@/viewer-host/viewer-with-fallback';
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
  const { run, viewer } = useLocalSearchParams<{ run?: string; viewer?: string }>();
  return __DEV__ ? <ViewerDev key={`${viewer}-${run}`} /> : null;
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

const styles = StyleSheet.create({
  root: { flex: 1 },
  classic: { flex: 1, padding: Spacing.four, gap: Spacing.two },
});

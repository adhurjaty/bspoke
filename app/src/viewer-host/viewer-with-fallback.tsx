// A channel's viewer with M11's fallback chain (T1): the chosen viewer; if it
// hangs or crashes, the default viewer (once), with a banner saying why; if
// that fails too, or this phone can't host viewers safely, Classic (the native
// chat screen, kept for 1.3.0 by M11-D4).
import { forwardRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { BUILT_IN_VIEWERS, type BuiltInViewer } from '@/viewers/generated/viewers';
import { ViewerHost, type DeathReason, type RequestHandler, type ViewerHostHandle } from './viewer-host';

export const DEFAULT_VIEWER: BuiltInViewer = BUILT_IN_VIEWERS.find((v) => v.id === 'default') ?? BUILT_IN_VIEWERS[0];

type Stage = { viewer: BuiltInViewer; attempt: number } | { classic: true };

type Props = {
  viewer: BuiltInViewer;
  onRequest: RequestHandler;
  /** The native chat screen, shown when no web viewer can run. */
  renderClassic: () => ReactNode;
  /** Told whenever the chain moves on (for logs and metrics). */
  onFallback?: (from: string, reason: DeathReason, detail: string) => void;
  /** Tests only: stands in for the default viewer. */
  defaultOverride?: BuiltInViewer;
};

function why(reason: DeathReason): string {
  return reason === 'hang' ? 'stopped responding' : reason === 'crash' ? 'crashed' : "can't run on this phone";
}

export const ViewerWithFallback = forwardRef<ViewerHostHandle, Props>(function ViewerWithFallback(
  { viewer, onRequest, renderClassic, onFallback, defaultOverride },
  ref,
) {
  const theme = useTheme();
  const [stage, setStage] = useState<Stage>({ viewer, attempt: 0 });
  const [banner, setBanner] = useState<string | null>(null);

  const onDead = (reason: DeathReason, detail: string) => {
    if ('classic' in stage) return;
    const from = stage.viewer;
    const def = defaultOverride ?? DEFAULT_VIEWER;
    onFallback?.(from.id, reason, detail);
    // No web view will do better on this phone.
    if (reason === 'unsupported') {
      setStage({ classic: true });
      setBanner(null);
      return;
    }
    // The default gets one more go (a fresh web view), whichever viewer failed.
    if (from.id !== def.id || stage.attempt === 0) {
      setStage({ viewer: def, attempt: 1 });
      setBanner(`${from.name} ${why(reason)}, so the ${from.id === def.id ? 'viewer was reloaded' : 'default viewer is shown'}.`);
      return;
    }
    setStage({ classic: true });
    setBanner(`The default viewer ${why(reason)} again, so the classic chat is shown.`);
  };

  return (
    <View style={styles.root}>
      {banner ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Dismisses this notice"
          onPress={() => setBanner(null)}
          style={[styles.banner, { backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="small">{banner}</ThemedText>
        </Pressable>
      ) : null}
      {'classic' in stage ? (
        renderClassic()
      ) : (
        <ViewerHost
          // A new attempt is a new web view.
          key={`${stage.viewer.id}-${stage.attempt}`}
          ref={ref}
          html={stage.viewer.html}
          onRequest={onRequest}
          onDead={onDead}
        />
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { flex: 1 },
  banner: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.two },
});

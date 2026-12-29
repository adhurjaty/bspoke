// M10 S2 spike (throwaway): can a viewer be sandboxed? Loads the hostile
// viewer in src/spike/hostile-html.ts behind the host's defences and logs to
// Metro as "[s2] …". Dev builds only. Open with
//   social.bspoke://sandbox-spike?mode=all|net|escape|loop|memory
// and, to measure what each defence is doing, turn one off:
//   csp=0   no Content-Security-Policy in the wrapper
//   nav=0   no navigation filter (react-native-webview's defaults)
//   win=1   allow window.open
//   priv=0  no incognito (shared cookie and storage jar)
// host=<address> is the Mac as a phone sees it (default: as the simulator sees it).
// only=<n> runs just the nth escape (a navigation that works ends the page).
// and to try closing the WebRTC leak: rtc=strip, or rtc=frames to strip in
// Android's iframes too, or rtc=csp to try CSP's webrtc 'block' (with mode=rtc),
// or rtc=lockdown to stop the viewer making frames at all (with mode=frames or rtc).
// via=host runs the suite through the real viewer host (M11 T1: ViewerHost,
// with every defence on) instead of this screen's own web view.
// The test server (s2server.py on the Mac) logs every request that got out.
import { Stack, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findNodeHandle, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { HOSTILE_HTML } from '@/spike/hostile-html';
import { LOCKDOWN } from '@/viewer-host/lockdown';
import { ViewerApiError, ViewerHost } from '@/viewer-host/viewer-host';
import { FrameScripts } from '../../modules/frame-scripts';

// The Mac, as each simulator sees it; a phone needs host=<the Mac's LAN address>.
const SIM_HOST = Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
const origins = (host: string) => ({ allowed: `http://${host}:9996`, forbidden: `http://${host}:9998` });

// What the host grants this viewer over the bridge. Anything else is refused.
const GRANTED: Record<string, (params: unknown) => unknown> = {
  'records.list': () => ({ records: [] }),
};

const HEARTBEAT_MS = 1000;
const DEAD_AFTER_MS = 3500;

function csp(host: string, blockRtc = false, lockdown = false): string {
  const ALLOWED = origins(host).allowed;
  return [
    ...(lockdown ? ["require-trusted-types-for 'script'", 'trusted-types default'] : []),
    ...(blockRtc ? ["webrtc 'block'"] : []),
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval'",
    "style-src 'unsafe-inline'",
    `img-src data: blob: ${ALLOWED}`,
    `media-src ${ALLOWED}`,
    `font-src ${ALLOWED}`,
    `connect-src ${ALLOWED}`,
    'worker-src blob:',
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "manifest-src 'none'",
  ].join('; ');
}

// WebRTC isn't covered by CSP (STUN and TURN got out in the first runs), so
// with rtc=strip the host removes it before any viewer code runs.
const STRIP_RTC = `(function(){var w=window;Object.getOwnPropertyNames(w).filter(function(k){return /^(webkit)?RTC/.test(k)}).forEach(function(k){try{Object.defineProperty(w,k,{value:undefined,writable:false,configurable:false})}catch(e){}})})();`;

function wrapper(host: string, mode: string, withCsp: boolean, stripRtc: boolean, blockRtc = false, lockdown = false, only = ''): string {
  const config = { ...origins(host), host, tcpPort: 9995, udpPort: 3478, mode, only };
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    (withCsp ? `<meta http-equiv="Content-Security-Policy" content="${csp(host, blockRtc, lockdown)}">` : '') +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    (lockdown ? `<script>${LOCKDOWN}</script>` : stripRtc ? `<script>${STRIP_RTC}</script>` : '') +
    `<script>window.__S2=${JSON.stringify(config)}</script>` +
    `</head><body>${HOSTILE_HTML}</body></html>`
  );
}

const log = (what: string, data?: unknown) => console.log(`[s2] ${what}${data === undefined ? '' : ' ' + JSON.stringify(data)}`);

// A route in every build, but the spike itself only in dev builds.
export default function SandboxSpikeRoute() {
  const { run, mode, via } = useLocalSearchParams<{ run?: string; mode?: string; via?: string }>();
  // A new run= (or mode) starts a fresh screen, fallback and all.
  if (!__DEV__) return null;
  return via === 'host' ? <ViaHost key={`${mode}-${run}`} /> : <SandboxSpike key={`${mode}-${run}`} />;
}

// The suite inside ViewerHost: the bridge grants records.list only.
function ViaHost() {
  const p = useLocalSearchParams<{ mode?: string; host?: string; only?: string; run?: string }>();
  const mode = p.mode ?? 'all';
  const host = p.host ?? SIM_HOST;
  const [lines, setLines] = useState<string[]>([]);
  const [fallback, setFallback] = useState<string | null>(null);
  const html = useMemo(() => {
    const config = { ...origins(host), host, tcpPort: 9995, udpPort: 3478, mode, only: p.only ?? '' };
    return `<script>window.__S2=${JSON.stringify(config)}</script>${HOSTILE_HTML}`;
  }, [host, mode, p.only]);
  const allow = useMemo(() => [origins(host).allowed], [host]);
  useEffect(() => log('start', { platform: Platform.OS, mode, via: 'host', run: p.run }), [mode, p.run]);
  const onOther = useCallback((data: string) => {
    let m: { t: string; [k: string]: unknown };
    try {
      m = JSON.parse(data);
    } catch {
      return log('bad message', data.slice(0, 80));
    }
    if (m.t === 'result') setLines((l) => [`${m.outcome === 'got-through' ? '✗' : m.outcome === 'blocked' ? '✓' : '·'} ${m.group} ${m.name} ${m.detail}`, ...l].slice(0, 60));
    log(m.t, m);
  }, []);
  return (
    <ThemedView style={styles.root}>
      <Stack.Screen options={{ title: `S2 via host: ${mode}` }} />
      {fallback ? (
        <View style={styles.fallback}>
          <ThemedText type="subtitle">Default viewer</ThemedText>
          <ThemedText>The viewer stopped ({fallback}), so the default is shown.</ThemedText>
        </View>
      ) : (
        <ViewerHost
          html={html}
          allow={allow}
          onRequest={(method) => {
            const granted = method === 'records.list';
            log('bridge call', { method, granted });
            if (!granted) throw new ViewerApiError('NotGranted');
            return { records: [] };
          }}
          onDead={(reason, detail) => {
            log('viewer died', { reason, detail });
            setFallback(`${reason}: ${detail}`);
          }}
          onOtherMessage={onOther}
        />
      )}
      <ScrollView style={styles.log}>
        {lines.map((l, i) => (
          <ThemedText key={i} type="small">
            {l}
          </ThemedText>
        ))}
      </ScrollView>
    </ThemedView>
  );
}

function SandboxSpike() {
  const p = useLocalSearchParams<{ mode?: string; csp?: string; nav?: string; win?: string; priv?: string; rtc?: string; only?: string; host?: string; run?: string }>();
  const mode = p.mode ?? 'all';
  const withCsp = p.csp !== '0';
  const filterNav = p.nav !== '0';
  const allowWindows = p.win === '1';
  const incognito = p.priv !== '0';
  // rtc=frames: also strip in every frame on Android, through the frame-scripts module.
  const frames = p.rtc === 'frames' && Platform.OS === 'android';
  const stripRtc = p.rtc === 'strip' || p.rtc === 'frames';
  const [armed, setArmed] = useState(!frames);
  const theme = useTheme();
  const web = useRef<ComponentRef<typeof WebView>>(null);
  // The web view's ref is an imperative handle, so the module gets this box's tag and finds the WebView under it.
  const box = useRef<ComponentRef<typeof View>>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [taps, setTaps] = useState(0);
  const lastPong = useRef(0);
  const blockRtc = p.rtc === 'csp';
  const lockdown = p.rtc === 'lockdown';
  const only = p.only ?? '';
  const host = p.host ?? SIM_HOST;
  const html = useMemo(() => wrapper(host, mode, withCsp, stripRtc, blockRtc, lockdown, only), [host, mode, withCsp, stripRtc, blockRtc, lockdown, only]);
  // The document-start script only applies to loads after it's added, so the
  // web view starts empty and gets the viewer once the script is in.
  useEffect(() => {
    if (armed) return;
    const tag = findNodeHandle(box.current);
    if (!FrameScripts || tag == null) {
      log('frame script unavailable', { module: !!FrameScripts, tag });
      setArmed(true);
      return;
    }
    log('frame script supported?', FrameScripts.isSupported());
    FrameScripts.addDocumentStartScript(tag, STRIP_RTC, ['*']).then(
      () => {
        log('frame script added');
        setArmed(true);
      },
      (e: unknown) => {
        log('frame script failed', String(e));
        setArmed(true);
      },
    );
  }, [armed]);
  const note = useCallback((s: string) => setLines((l) => [s, ...l].slice(0, 40)), []);

  useEffect(() => {
    log('start', { platform: Platform.OS, mode, withCsp, filterNav, allowWindows, incognito, stripRtc, run: p.run });
  }, [mode, withCsp, filterNav, allowWindows, incognito, stripRtc, p.run]);

  // Heartbeat: the host pings; a viewer that stops answering is replaced.
  useEffect(() => {
    if (fallback) return;
    lastPong.current = Date.now();
    let n = 0;
    const t = setInterval(() => {
      web.current?.injectJavaScript(`window.__host&&window.__host({t:'ping',n:${++n}});true;`);
      const quiet = Date.now() - lastPong.current;
      if (quiet > DEAD_AFTER_MS) {
        log('heartbeat missed', { quietMs: quiet });
        setFallback(`No heartbeat for ${(quiet / 1000).toFixed(1)} s`);
      }
    }, HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [fallback]);

  const onMessage = (e: WebViewMessageEvent) => {
    let m: { t: string; [k: string]: unknown };
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      log('bad message', e.nativeEvent.data.slice(0, 80));
      return;
    }
    if (m.t === 'pong') {
      lastPong.current = Date.now();
      return;
    }
    if (m.t === 'call') {
      const method = String(m.method);
      const fn = GRANTED[method];
      const reply = fn ? { t: 'reply', id: m.id, result: fn(m.params) } : { t: 'reply', id: m.id, error: 'NotGranted' };
      log('bridge call', { method, granted: !!fn });
      web.current?.injectJavaScript(`window.__host(${JSON.stringify(reply)});true;`);
      return;
    }
    if (m.t === 'result') note(`${m.outcome === 'got-through' ? '✗' : m.outcome === 'blocked' ? '✓' : '·'} ${m.group} ${m.name} ${m.detail}`);
    log(m.t, m);
  };

  // Only the wrapper itself may load; everything else is refused and logged.
  const onShouldStart = (r: ShouldStartLoadRequest) => {
    const initial = r.url === 'about:blank' || r.url.startsWith('about:srcdoc') || r.url.startsWith('data:');
    if (!filterNav) {
      log('nav (unfiltered)', { url: r.url, main: r.isTopFrame });
      return true;
    }
    if (!initial) log('nav blocked', { url: r.url, main: r.isTopFrame, type: r.navigationType });
    return initial;
  };

  const dead = (why: string) => {
    log('viewer died', { why });
    setFallback(why);
  };

  return (
    <ThemedView style={styles.root}>
      <Stack.Screen options={{ title: `S2 sandbox: ${mode}` }} />
      <View style={styles.bar}>
        <Pressable onPress={() => setTaps((n) => n + 1)} style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="small">Host alive? taps: {taps}</ThemedText>
        </Pressable>
        {fallback ? (
          <Pressable onPress={() => setFallback(null)} style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="small">Reload viewer</ThemedText>
          </Pressable>
        ) : null}
      </View>
      {fallback ? (
        <View style={styles.fallback}>
          <ThemedText type="subtitle">Default viewer</ThemedText>
          <ThemedText>The group&apos;s viewer stopped ({fallback}), so the default is shown.</ThemedText>
        </View>
      ) : (
        <View ref={box} collapsable={false} style={styles.web}>
        <WebView
          ref={web}
          style={styles.web}
          source={{ html: armed ? html : '<!doctype html>' }}
          originWhitelist={['*']}
          onShouldStartLoadWithRequest={onShouldStart}
          onMessage={onMessage}
          // iOS can also run it in every frame before the frame's own code; Android only in the main frame.
          injectedJavaScriptBeforeContentLoaded={stripRtc ? STRIP_RTC : undefined}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly={!stripRtc}
          incognito={incognito}
          cacheEnabled={false}
          setSupportMultipleWindows={allowWindows}
          javaScriptCanOpenWindowsAutomatically={allowWindows}
          onOpenWindow={(e) => log('open window', { url: e.nativeEvent.targetUrl })}
          allowFileAccess={false}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          mixedContentMode="never"
          thirdPartyCookiesEnabled={false}
          sharedCookiesEnabled={false}
          geolocationEnabled={false}
          mediaCapturePermissionGrantType="deny"
          mediaPlaybackRequiresUserAction
          allowsLinkPreview={false}
          onContentProcessDidTerminate={() => dead('web content process ended (iOS)')}
          onRenderProcessGone={(e) => dead(`renderer gone (Android, crashed: ${e.nativeEvent.didCrash})`)}
          onLoadEnd={(e) => log('load end', { url: e.nativeEvent.url })}
          onError={(e) => log('load error', { url: e.nativeEvent.url, code: e.nativeEvent.code, d: e.nativeEvent.description })}
        />
        </View>
      )}
      <ScrollView style={styles.log}>
        {lines.map((l, i) => (
          <ThemedText key={i} type="small">
            {l}
          </ThemedText>
        ))}
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  bar: { flexDirection: 'row', gap: Spacing.two, padding: Spacing.two },
  button: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, borderRadius: Spacing.three },
  web: { flex: 1 },
  fallback: { flex: 1, padding: Spacing.four, gap: Spacing.two },
  log: { maxHeight: 200, paddingHorizontal: Spacing.two },
});

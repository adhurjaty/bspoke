// Runs one viewer in a sandboxed web view and carries API v0 envelopes
// between it and the host (M11 T1). The defences are M10 S2's: the sandbox
// document (CSP, the no-frames lockdown, bspoke.js before viewer code), an
// opaque origin (HTML source, no baseUrl), the navigation filter, one window,
// incognito, no file access, the heartbeat and the crash callbacks. On Android
// the bridge is the host's own web message listener (frame-scripts module);
// react-native-webview's messaging stays off, so its addJavascriptInterface
// fallback is never used (M10 T3).
import type { EventName, Events, HostEnvelope, Method } from '@bspoke/viewer-api';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentRef } from 'react';
import { AppState, findNodeHandle, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';

import { FrameScripts, type FrameMessage } from '../../modules/frame-scripts';
import { ViewerApiError } from './errors';
import { sandboxDocument } from './sandbox';

const HEARTBEAT_MS = 1000;
const DEAD_AFTER_MS = 3500;
/** From the start of loading to the first pong: a viewer that loops while loading is caught too. */
const FIRST_PONG_MS = 6000;
/** After the app comes back (or the JS thread was held up), before a missing pong counts. */
const RESUME_GRACE_MS = 2500;
/** The page's handle on the Android listener (window.bspokeHost). */
const ANDROID_OBJECT = 'bspokeHost';

export type DeathReason = 'hang' | 'crash' | 'unsupported';

export { ViewerApiError };

export type RequestHandler = (method: Method, params: unknown) => unknown | Promise<unknown>;

export type ViewerHostHandle = {
  /** Push an event to the viewer. */
  emit<E extends EventName>(event: E, data: Events[E]): void;
};

type Props = {
  /** The viewer's own HTML. */
  html: string;
  /** Network origins the viewer may reach. Built-in viewers: none. */
  allow?: readonly string[];
  /** Answers the viewer's requests (the bridge, T2). Throw ViewerApiError to reject. */
  onRequest: RequestHandler;
  /** The viewer stopped answering, its process ended, or this phone can't host viewers safely. */
  onDead: (reason: DeathReason, detail: string) => void;
  /** Dev only: messages that aren't API envelopes (the S2 suite reports this way). */
  onOtherMessage?: (data: string) => void;
  style?: StyleProp<ViewStyle>;
};

const log = (what: string, data?: unknown) => {
  if (__DEV__) console.log(`[viewer-host] ${what}${data === undefined ? '' : ' ' + JSON.stringify(data)}`);
};

export const ViewerHost = forwardRef<ViewerHostHandle, Props>(function ViewerHost(
  { html, allow, onRequest, onDead, onOtherMessage, style },
  ref,
) {
  const web = useRef<ComponentRef<typeof WebView>>(null);
  // The module finds the WebView under this box (the web view's own ref is an imperative handle).
  const box = useRef<ComponentRef<typeof View>>(null);
  const android = Platform.OS === 'android';
  // Android: the page loads only after the listener is in, so the page has window.bspokeHost from the start.
  const [armed, setArmed] = useState(!android);
  // The native view exists once the box has been laid out; the module needs it.
  const [laidOut, setLaidOut] = useState(false);
  const dead = useRef(false);
  const lastPong = useRef(0);
  const tagRef = useRef<number | null>(null);
  // Set while waiting for the old renderer to be gone before the fallback starts.
  const handoff = useRef<(() => void) | null>(null);
  const doc = useMemo(() => sandboxDocument(html, allow), [html, allow]);

  // Latest callbacks without re-running effects.
  const handlers = useRef({ onRequest, onDead, onOtherMessage });
  useEffect(() => {
    handlers.current = { onRequest, onDead, onOtherMessage };
  });

  const die = useCallback(
    (reason: DeathReason, detail: string) => {
      if (dead.current) return;
      dead.current = true;
      log('viewer died', { reason, detail });
      // Android: every WebView shares one renderer, so a looping viewer would
      // freeze the fallback too. End the renderer first; a new one starts.
      const fs = FrameScripts;
      const tag = tagRef.current;
      if (reason === 'hang' && android && fs?.canTerminateRenderer() && tag != null) {
        // Hand over only once this web view reports the renderer gone (or after
        // 2 s): a web view made sooner can attach to the dying process.
        let done = false;
        const go = () => {
          if (done) return;
          done = true;
          handoff.current = null;
          handlers.current.onDead(reason, detail);
        };
        handoff.current = go;
        setTimeout(go, 2000);
        fs.terminateRenderer(tag).then(
          (ended) => {
            log('renderer ended', { ended });
            if (!ended) go();
          },
          (e: unknown) => {
            log('renderer could not be ended', String(e));
            go();
          },
        );
        return;
      }
      handlers.current.onDead(reason, detail);
    },
    [android],
  );

  const send = useCallback((m: HostEnvelope) => {
    if (dead.current) return;
    web.current?.injectJavaScript(`window.__bspoke&&window.__bspoke.receive(${JSON.stringify(m)});true;`);
  }, []);

  useImperativeHandle(ref, () => ({ emit: (event, data) => send({ bspoke: 0, kind: 'event', event, data, at: new Date().toISOString() }) }), [send]);

  const handle = useCallback(
    async (data: string) => {
      let m: { bspoke?: unknown; kind?: unknown; id?: unknown; method?: unknown; params?: unknown; n?: unknown };
      try {
        m = JSON.parse(data);
      } catch {
        m = {};
      }
      if (!m || typeof m !== 'object' || m.bspoke !== 0) {
        if (handlers.current.onOtherMessage) handlers.current.onOtherMessage(data);
        else log('dropped a message that is not an envelope', data.slice(0, 120));
        return;
      }
      if (m.kind === 'pong') {
        lastPong.current = Date.now();
        return;
      }
      if (m.kind !== 'request' || typeof m.id !== 'number' || typeof m.method !== 'string') {
        log('dropped a malformed envelope', { kind: m.kind });
        return;
      }
      const id = m.id;
      try {
        const result = await handlers.current.onRequest(m.method as Method, m.params ?? {});
        send({ bspoke: 0, kind: 'response', id, ok: true, result: result ?? null });
      } catch (e) {
        const error = e instanceof ViewerApiError ? e.error : 'InternalError';
        const message = e instanceof ViewerApiError ? e.message : __DEV__ ? String(e) : undefined;
        if (!(e instanceof ViewerApiError)) log('request failed', { method: m.method, e: String(e) });
        send({ bspoke: 0, kind: 'response', id, ok: false, error: { error: error as never, message } });
      }
    },
    [send],
  );

  // Android: our own listener, which says which frame and origin a message came from.
  useEffect(() => {
    if (!android || !laidOut) return;
    const tag = findNodeHandle(box.current);
    tagRef.current = tag ?? null;
    const fs = FrameScripts;
    if (!fs?.isMessageListenerSupported() || tag == null) {
      die('unsupported', fs ? 'no web message listener in this WebView' : 'frame-scripts module missing');
      return;
    }
    const sub = fs.addListener('onMessage', (e: FrameMessage) => {
      if (e.viewTag !== tag) return;
      // Only the viewer's own document: the main frame, with its opaque origin.
      if (!e.isMainFrame || e.origin !== 'null') {
        log('dropped a message from elsewhere', { origin: e.origin, main: e.isMainFrame });
        return;
      }
      void handle(e.data);
    });
    // A few tries, in case the native view is still being mounted.
    let cancelled = false;
    const attach = (triesLeft: number) =>
      fs.addMessageListener(tag, ANDROID_OBJECT).then(
        () => {
          log('listener added', { tag });
          if (!cancelled) setArmed(true);
        },
        (err: unknown) => {
          if (cancelled) return;
          if (triesLeft > 0 && /ERR_NO_VIEW|ERR_NO_WEBVIEW|No view|No WebView/.test(String(err))) setTimeout(() => attach(triesLeft - 1), 50);
          else die('unsupported', String(err));
        },
      );
    void attach(10);
    return () => {
      cancelled = true;
      sub.remove();
      void fs.removeMessageListener(tag);
    };
  }, [android, laidOut, die, handle]);

  // iOS: react-native-webview's handler. The viewer's document is about:blank;
  // anything else has navigated away (the filter should stop that first).
  const onMessage = (e: WebViewMessageEvent) => {
    if (e.nativeEvent.url !== 'about:blank') {
      log('dropped a message from elsewhere', { url: e.nativeEvent.url });
      return;
    }
    void handle(e.nativeEvent.data);
  };

  // Heartbeat, from when the viewer's page starts loading.
  useEffect(() => {
    if (!armed) return;
    lastPong.current = Date.now() + FIRST_PONG_MS - DEAD_AFTER_MS;
    let n = 0;
    let lastTick = Date.now();
    // While the app isn't in front (Android pauses its web views, for a
    // photo picker too), or after our own JS thread was held up, silence
    // says nothing about the viewer: start counting again, with some grace.
    const grace = () => (lastPong.current = Date.now() + RESUME_GRACE_MS);
    const t = setInterval(() => {
      const now = Date.now();
      const late = now - lastTick > HEARTBEAT_MS * 2;
      lastTick = now;
      if (AppState.currentState !== 'active' || late) {
        grace();
        return;
      }
      send({ bspoke: 0, kind: 'ping', n: ++n });
      const quiet = now - lastPong.current;
      if (quiet > DEAD_AFTER_MS) die('hang', `no heartbeat for ${(quiet / 1000).toFixed(1)} s`);
    }, HEARTBEAT_MS);
    const sub = AppState.addEventListener('change', grace);
    return () => {
      clearInterval(t);
      sub.remove();
    };
  }, [armed, send, die]);

  // Only the sandbox document itself may load.
  const onShouldStart = (r: ShouldStartLoadRequest) => {
    const ok = r.url === 'about:blank' || r.url.startsWith('about:srcdoc') || r.url.startsWith('data:');
    if (!ok) log('navigation blocked', { url: r.url.slice(0, 200), main: r.isTopFrame });
    return ok;
  };

  return (
    <View ref={box} collapsable={false} style={[styles.box, style]} onLayout={() => setLaidOut(true)}>
      <WebView
        ref={web}
        style={styles.web}
        source={{ html: armed ? doc : '<!doctype html>' }}
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={onShouldStart}
        // Android's messages come through FrameScripts; setting onMessage there would turn on react-native-webview's bridge.
        onMessage={android ? undefined : onMessage}
        onLoadEnd={() => armed && log('loaded')}
        incognito
        cacheEnabled={false}
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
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
        webviewDebuggingEnabled={__DEV__}
        onContentProcessDidTerminate={() => die('crash', 'web content process ended')}
        onRenderProcessGone={(e) => {
          if (handoff.current) {
            log('old renderer gone');
            handoff.current();
          } else die('crash', `renderer gone (crashed: ${e.nativeEvent.didCrash})`);
        }}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  box: { flex: 1 },
  web: { flex: 1, backgroundColor: 'transparent' },
});

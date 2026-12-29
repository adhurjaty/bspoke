// The entry point of the injected `bspoke.js`: run by the host before any of
// the viewer's code. It picks the platform's transport, builds the client and
// installs `window.bspoke` (for the viewer) and `window.__bspoke` (for the
// host's replies) as locked, frozen properties, so a viewer can't replace them
// or intercept what the host sends.

import { createClient } from './client.ts';

interface PostTarget {
  postMessage(data: string): void;
}

type HostWindow = typeof globalThis & {
  /** Android: the host's web message listener (WebViewCompat.addWebMessageListener). */
  bspokeHost?: PostTarget;
  /** iOS: react-native-webview's message handler. */
  ReactNativeWebView?: PostTarget;
};

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

export function install(w: HostWindow): boolean {
  const target = w.bspokeHost ?? w.ReactNativeWebView;
  if (!target || 'bspoke' in w) return false;
  // Captured before any viewer code runs (see createClient).
  const post = target.postMessage;
  const apply = Reflect.apply;
  const { bspoke, receive } = createClient({ send: (json) => apply(post, target, [json]) });
  const lock = { writable: false, configurable: false, enumerable: false } as const;
  Object.defineProperty(w, 'bspoke', { value: deepFreeze(bspoke), ...lock });
  Object.defineProperty(w, '__bspoke', { value: Object.freeze({ receive }), ...lock });
  return true;
}

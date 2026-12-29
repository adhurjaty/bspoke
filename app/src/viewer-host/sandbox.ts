// The document a viewer runs in (M10 S2): the host's own elements first in
// <head>, then the viewer's HTML. The parser merges the viewer's <html> and
// <head> into the ones ours opened, so our CSP and scripts come before
// anything the viewer wrote, whatever shape its document has.
import { BSPOKE_JS } from '@/viewers/generated/bspoke-js';
import { LOCKDOWN } from './lockdown';

/**
 * The Content-Security-Policy every viewer gets. `allow` is the viewer's
 * network allowlist as origins (`https://api.song.link`); built-in viewers
 * have none, so nothing leaves the page. Frames, objects, forms, <base> and
 * manifests are always blocked, and Trusted Types routes every HTML string
 * through the lockdown's default policy.
 */
export function viewerCsp(allow: readonly string[] = []): string {
  for (const o of allow) {
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o) && !(__DEV__ && /^http:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o))) {
      throw new Error(`Not an origin: ${o}`);
    }
  }
  const net = allow.join(' ');
  return [
    "require-trusted-types-for 'script'",
    'trusted-types default',
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval'",
    "style-src 'unsafe-inline'",
    `img-src data: blob:${net ? ' ' + net : ''}`,
    `media-src data: blob:${net ? ' ' + net : ''}`,
    `font-src data:${net ? ' ' + net : ''}`,
    `connect-src ${net || "'none'"}`,
    'worker-src blob:',
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "manifest-src 'none'",
  ].join('; ');
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** A viewer's HTML inside the host's sandbox document. */
export function sandboxDocument(viewerHtml: string, allow: readonly string[] = []): string {
  // Drop a BOM and the viewer's doctype: ours comes first.
  const body = viewerHtml.replace(/^﻿/, '').replace(/^\s*<!doctype[^>]*>/i, '');
  return (
    '<!doctype html><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(viewerCsp(allow))}">` +
    `<script>${LOCKDOWN}</script>` +
    `<script>${BSPOKE_JS}</script>` +
    body
  );
}

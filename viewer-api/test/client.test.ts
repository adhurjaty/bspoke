import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, BspokeError, API_VERSION } from '../src/index.ts';
import type { RequestEnvelope } from '../src/index.ts';

function setup() {
  const sent: RequestEnvelope[] = [];
  const { bspoke, receive } = createClient({ send: (json) => sent.push(JSON.parse(json)) });
  const reply = (id: number, result: unknown) => receive({ bspoke: API_VERSION, kind: 'response', id, ok: true, result });
  return { bspoke, receive, sent, reply };
}

test('a request goes out as an envelope and resolves with its result', async () => {
  const { bspoke, sent, reply } = setup();
  const p = bspoke.records.list({ collection: 'social.bspoke.chat.message', limit: 10 });
  assert.deepEqual(sent[0], {
    bspoke: 0, kind: 'request', id: 1, method: 'records.list',
    params: { collection: 'social.bspoke.chat.message', limit: 10 },
  });
  reply(1, { records: [], cursor: 'c1' });
  assert.deepEqual(await p, { records: [], cursor: 'c1' });
});

test('responses match requests by id, in any order', async () => {
  const { bspoke, reply } = setup();
  const a = bspoke.blobs.get({ uri: 'at://a', cid: 'x' });
  const b = bspoke.links.open('https://example.com');
  reply(2, { opened: false });
  reply(1, { dataUrl: 'data:image/png;base64,AA', mimeType: 'image/png' });
  assert.equal(await a, 'data:image/png;base64,AA');
  assert.equal(await b, false);
});

test('an error response rejects with a BspokeError', async () => {
  const { bspoke, receive } = setup();
  const p = bspoke.records.create('social.bspoke.chat.message', { text: 'hi' });
  receive({ bspoke: API_VERSION, kind: 'response', id: 1, ok: false, error: { error: 'NotGranted', message: 'no' } });
  await assert.rejects(p, (e: unknown) => e instanceof BspokeError && e.error === 'NotGranted' && e.message === 'no');
});

test('events reach their handlers until unsubscribed; a throwing handler is logged', () => {
  const { bspoke, receive, sent } = setup();
  const got: boolean[] = [];
  const off = bspoke.on('reduceMotion', (d) => got.push(d.reduceMotion));
  bspoke.on('reduceMotion', () => { throw new Error('boom'); });
  const ev = (v: boolean) => receive({ bspoke: API_VERSION, kind: 'event', event: 'reduceMotion', data: { reduceMotion: v }, at: '' });
  ev(true);
  off();
  ev(false);
  assert.deepEqual(got, [true]);
  assert.equal(sent.filter((m) => m.method === 'viewer.log').length, 2);
});

test('a ping is answered with a pong carrying the same number', () => {
  const { receive, sent } = setup();
  receive({ bspoke: API_VERSION, kind: 'ping', n: 7 });
  assert.deepEqual(sent, [{ bspoke: 0, kind: 'pong', n: 7 }]);
});

test('envelopes from another version and unknown ids are ignored', async () => {
  const { bspoke, receive, reply } = setup();
  const p = bspoke.group.get();
  receive({ bspoke: 1 as never, kind: 'response', id: 1, ok: true, result: 'wrong' });
  reply(99, 'stray');
  reply(1, { name: 'G' });
  assert.deepEqual(await p, { name: 'G' });
});

test('install puts a locked, frozen client on the window and answers pings through the transport', async () => {
  const { install } = await import('../src/bootstrap.ts');
  const sent: string[] = [];
  const w: Record<string, unknown> = { ReactNativeWebView: { postMessage: (s: string) => sent.push(s) } };
  assert.equal(install(w as never), true);
  const b = w.bspoke as { records: object };
  assert.throws(() => { (w as { bspoke: unknown }).bspoke = {}; });
  assert.ok(Object.isFrozen(b) && Object.isFrozen(b.records));
  (w.__bspoke as { receive: (m: unknown) => void }).receive({ bspoke: 0, kind: 'ping', n: 1 });
  assert.deepEqual(JSON.parse(sent[0]), { bspoke: 0, kind: 'pong', n: 1 });
  assert.equal(install(w as never), false, 'a second install does nothing');
});

test('install prefers the Android listener and does nothing without a transport', async () => {
  const { install } = await import('../src/bootstrap.ts');
  const got: string[] = [];
  const w: Record<string, unknown> = {
    bspokeHost: { postMessage: (s: string) => got.push('android:' + s) },
    ReactNativeWebView: { postMessage: (s: string) => got.push('ios:' + s) },
  };
  install(w as never);
  (w.__bspoke as { receive: (m: unknown) => void }).receive({ bspoke: 0, kind: 'ping', n: 2 });
  assert.ok(got[0].startsWith('android:'));
  assert.equal(install({} as never), false);
});

test('the heartbeat survives a viewer patching globals after install', async () => {
  const { install } = await import('../src/bootstrap.ts');
  const sent: string[] = [];
  const w: Record<string, unknown> = { ReactNativeWebView: { postMessage: (s: string) => sent.push(s) } };
  install(w as never);
  const saved = { apply: Reflect.apply, fapply: Function.prototype.apply, stringify: JSON.stringify };
  try {
    Reflect.apply = (() => null) as never;
    Function.prototype.apply = (() => null) as never;
    JSON.stringify = (() => 'poisoned') as never;
    (w.__bspoke as { receive: (m: unknown) => void }).receive({ bspoke: 0, kind: 'ping', n: 5 });
  } finally {
    Reflect.apply = saved.apply;
    Function.prototype.apply = saved.fapply;
    JSON.stringify = saved.stringify;
  }
  assert.deepEqual(JSON.parse(sent[0]), { bspoke: 0, kind: 'pong', n: 5 });
});

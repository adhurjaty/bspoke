/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { MessageView } from '../src/lib/api.ts';
import type { Outgoing } from '../src/lib/use-chat.ts';
import {
  createBridge,
  MESSAGE,
  parseUri,
  recordEvents,
  sendEvents,
  toGroupView,
  toMemberView,
  toPendingSend,
  toRecordView,
  type BridgeDeps,
} from '../src/viewer-host/bridge.ts';
import { ViewerApiError } from '../src/viewer-host/errors.ts';

const ME = 'did:plc:me';
const ANN = 'did:plc:ann';
const SPACE = 'at:space/did:plc:group/social.bspoke.group/self';
const uri = (author: string, rkey: string) => `${SPACE}/${author}/${MESSAGE}/${rkey}`;

function msg(rkey: string, over: Partial<MessageView> = {}): MessageView {
  return {
    uri: uri(ANN, rkey),
    cid: `cid-${rkey}`,
    author: { did: ANN, handle: 'ann.bspoke.social', isMember: true },
    text: `hello ${rkey}`,
    topic: 'general',
    createdAt: '2026-12-01T10:00:00.000Z',
    sentAt: `2026-12-01T10:00:0${rkey.length % 10}.000Z`,
    ...over,
  } as MessageView;
}

function out(id: string, over: Partial<Outgoing> = {}): Outgoing {
  return {
    id,
    text: `pending ${id}`,
    images: [],
    createdAt: '2026-12-01T11:00:00.000Z',
    state: 'sending',
    rkey: `rk${id}`,
    uri: uri(ME, `rk${id}`),
    tries: 0,
    ...over,
  };
}

const THEME = {
  scheme: 'light' as const,
  fontScale: 1,
  colors: { text: '#000', textSecondary: '#666', background: '#fff', backgroundElement: '#eee', backgroundSelected: '#ddd', accent: '#44c', accentSoft: '#eef', accentBorder: '#99e', danger: '#c22' },
};

type Calls = Record<string, unknown[][]>;

function setup(over: Partial<BridgeDeps> = {}, state: { messages?: MessageView[]; outgoing?: Outgoing[]; pages?: Record<string, { messages: MessageView[]; cursor?: string }> } = {}) {
  const calls: Calls = {};
  const rec =
    <A extends unknown[], R>(name: string, ret?: (...a: A) => R) =>
    (...a: A): R => {
      (calls[name] ??= []).push(a);
      return ret ? ret(...a) : (undefined as R);
    };
  const messages = state.messages ?? [msg('a'), msg('b')];
  const deps: BridgeDeps = {
    me: ME,
    space: SPACE,
    topic: 'general',
    messages: () => messages,
    outgoing: () => state.outgoing ?? [],
    online: () => true,
    theme: () => THEME,
    reduceMotion: () => false,
    layout: () => ({ composerHeight: 0, keyboardHeight: 0 }),
    group: async () => ({ space: SPACE, name: 'Hikers', owner: ANN, createdAt: '2026-01-01T00:00:00Z', memberCount: 3, topics: [{ slug: 'general', name: 'General', pinned: true }] }) as never,
    members: async () => [{ did: ANN, handle: 'ann.bspoke.social', joinedAt: '2026-01-01T00:00:00Z', isOwner: true }, { did: ME, joinedAt: '2026-02-01T00:00:00Z', displayName: 'Me' }] as never,
    fetchMessages: rec('fetchMessages', (p: { topic?: string; cursor?: string; limit?: number }) => Promise.resolve(state.pages?.[p.cursor ?? 'first'] ?? { messages })),
    react: rec('react', () => null),
    retry: rec('retry'),
    discard: rec('discard', (id: string) => (state.outgoing ?? []).find((o) => o.id === id)?.state === 'failed'),
    composer: { focus: rec('focus'), setDraft: rec('setDraft'), setVisible: rec('setVisible') },
    openImages: rec('openImages'),
    blob: rec('blob', (m: MessageView, cid: string, mime: string) =>
      cid === 'gone' ? Promise.reject(Object.assign(new Error('x'), { status: 404 })) : cid === 'net' ? Promise.reject(new Error('offline')) : Promise.resolve(`data:${mime};base64,QUJD`),
    ),
    openMenu: rec('openMenu'),
    openLink: rec('openLink', () => Promise.resolve(true)),
    log: rec('log'),
    onReady: rec('onReady'),
    ...over,
  };
  return { bridge: createBridge(deps), calls };
}

async function rejects(p: Promise<unknown>, error: string) {
  await assert.rejects(p, (e: unknown) => e instanceof ViewerApiError && e.error === error);
}

// --- Mapping ----------------------------------------------------------------

test('parseUri reads both URI forms', () => {
  assert.deepEqual(parseUri(uri(ANN, '3abc')), { collection: MESSAGE, rkey: '3abc' });
  assert.deepEqual(parseUri(`at://${ANN}/${MESSAGE}/3abc`), { collection: MESSAGE, rkey: '3abc' });
  assert.equal(parseUri('nonsense'), null);
  assert.equal(parseUri('at://x/notansid/3abc'), null);
});

test('toRecordView maps a message, rebuilding the record when the backend has none yet', () => {
  const m = msg('a', {
    editedAt: '2026-12-02T00:00:00Z',
    images: [{ cid: 'img1', mimeType: 'image/jpeg', alt: 'a hill', aspectRatio: { width: 4, height: 3 } }],
    reactions: [
      { emoji: '👍', count: 2, reactors: [{ did: ANN, rkey: 'r1' }, { did: ME, rkey: 'r2' }, { did: ME, rkey: 'r3' }] },
      { emoji: '🎉', count: 1, reactors: [{ did: ANN, rkey: 'r4' }] },
    ],
  } as Partial<MessageView>);
  const v = toRecordView(m, ME);
  assert.equal(v.uri, m.uri);
  assert.equal(v.cid, 'cid-a');
  assert.equal(v.collection, MESSAGE);
  assert.equal(v.rkey, 'a');
  assert.deepEqual(v.author, { did: ANN, handle: 'ann.bspoke.social', isMember: true });
  assert.equal(v.indexedAt, m.sentAt, 'indexedAt is when the PDS accepted it, not createdAt');
  assert.equal(v.editedAt, '2026-12-02T00:00:00Z');
  assert.deepEqual(v.value, {
    $type: MESSAGE,
    text: 'hello a',
    topic: 'general',
    createdAt: m.createdAt,
    embeds: [{ $type: `${MESSAGE}#imageEmbed`, image: { $type: 'blob', ref: { $link: 'img1' }, mimeType: 'image/jpeg', size: 0 }, alt: 'a hill', aspectRatio: { width: 4, height: 3 } }],
  });
  assert.deepEqual(v.reactions, [
    { emoji: '👍', count: 2, reactors: [ANN, ME], mine: true },
    { emoji: '🎉', count: 1, reactors: [ANN], mine: false },
  ]);
});

test('toRecordView passes the record as written through when the backend sends it (D2)', () => {
  const record = { $type: MESSAGE, text: 'hi', facets: [{ x: 1 }], createdAt: 'whenever' };
  assert.deepEqual(toRecordView(msg('a', { record } as Partial<MessageView>), ME).value, record);
  // Not a message record: rebuilt from the indexed fields instead.
  const odd = toRecordView(msg('a', { record: { $type: 'something.else', text: 'x' } } as Partial<MessageView>), ME).value;
  assert.equal(odd.$type, MESSAGE);
  assert.notEqual(odd.text, 'x');
});

test('toRecordView: an unverified handle, an alias, no reactions', () => {
  const v = toRecordView(msg('a', { author: { did: ANN, displayName: 'Ann', isMember: false } } as Partial<MessageView>), ME);
  assert.deepEqual(v.author, { did: ANN, handle: 'handle.invalid', displayName: 'Ann', isMember: false });
  assert.equal('reactions' in v, false);
  assert.equal('editedAt' in v, false);
});

test('toPendingSend maps each state', () => {
  assert.equal(toPendingSend(out('1'), 'general').state, 'sending');
  assert.equal(toPendingSend(out('1', { images: [{ uri: 'file:///x', mimeType: 'image/jpeg', size: 1, width: 1, height: 1 }] }), 'general').state, 'uploading');
  assert.equal(toPendingSend(out('1', { state: 'queued' }), 'general').state, 'queued');
  assert.equal(toPendingSend(out('1', { state: 'sent' }), 'general').state, 'sent');
  assert.equal(toPendingSend(out('1', { state: 'delayed' }), 'general').state, 'sent');
  const failed = toPendingSend(out('1', { state: 'failed', error: 'Too long' }), 'general');
  assert.deepEqual(failed, {
    id: '1',
    op: 'create',
    uri: uri(ME, 'rk1'),
    collection: MESSAGE,
    state: 'failed',
    value: { $type: MESSAGE, text: 'pending 1', topic: 'general', createdAt: '2026-12-01T11:00:00.000Z' },
    createdAt: '2026-12-01T11:00:00.000Z',
    error: 'Too long',
  });
});

test('toPendingSend carries its photos’ thumbnails', () => {
  const p = toPendingSend(
    out('1', {
      images: [
        { uri: 'file:///a', mimeType: 'image/jpeg', size: 1, width: 4, height: 3, thumbnail: 'data:image/jpeg;base64,AA' },
        { uri: 'file:///b', mimeType: 'image/gif', size: 1, width: 1, height: 2 },
      ],
    }),
    'general',
  );
  assert.deepEqual(p.images, [
    { thumbnail: 'data:image/jpeg;base64,AA', width: 4, height: 3, mimeType: 'image/jpeg' },
    { thumbnail: '', width: 1, height: 2, mimeType: 'image/gif' },
  ]);
  assert.equal('images' in toPendingSend(out('2'), 'general'), false);
});

test('toGroupView and toMemberView', () => {
  assert.deepEqual(toGroupView({ space: SPACE, name: 'G', owner: ANN, createdAt: 'x', topics: [{ slug: 's', name: 'S', pinned: false }] } as never), {
    space: SPACE,
    name: 'G',
    memberCount: 0,
    topics: [{ slug: 's', name: 'S', pinned: false }],
  });
  assert.deepEqual(toMemberView({ did: ME, joinedAt: 'j' } as never), { did: ME, handle: 'handle.invalid', isMember: true, joinedAt: 'j', isOwner: false });
});

// --- Events -----------------------------------------------------------------

test('recordEvents: creates oldest first, updates, reactions alone, deletes', () => {
  const a = msg('a');
  const b = msg('b');
  const prev = [b, a];
  const next = [
    msg('d'),
    msg('c'),
    msg('b', { reactions: [{ emoji: '👍', count: 1, reactors: [{ did: ME, rkey: 'r' }] }] } as Partial<MessageView>),
  ];
  const events = recordEvents(prev, next, ME);
  assert.deepEqual(
    events.map((e) => {
      const d = e.data as { op?: string; record?: { rkey: string }; uri?: string; subject?: string };
      return [e.event, d.op ?? '', d.record?.rkey ?? d.uri ?? d.subject];
    }),
    [
      ['reactions', '', b.uri],
      ['record', 'create', 'c'],
      ['record', 'create', 'd'],
      ['record', 'delete', a.uri],
    ],
  );
  const edited = recordEvents([a], [msg('a', { text: 'changed', editedAt: '2026-12-03T00:00:00Z' })], ME);
  assert.equal(edited.length, 1);
  assert.equal(edited[0].event, 'record');
  assert.equal((edited[0].data as { op: string }).op, 'update');
  assert.deepEqual(recordEvents([a], [msg('a')], ME), [], 'nothing changed, nothing sent');
});

test('sendEvents: new and changed sends, then removed ones', () => {
  const p1 = toPendingSend(out('1'), 'general');
  const p2 = toPendingSend(out('2'), 'general');
  const p1failed = toPendingSend(out('1', { state: 'failed', error: 'x' }), 'general');
  assert.deepEqual(sendEvents([p1, p2], [p1failed]), [
    { event: 'send', data: p1failed },
    { event: 'send.removed', data: { id: '2' } },
  ]);
  assert.deepEqual(sendEvents([p1], [p1]), []);
});

// --- Requests ---------------------------------------------------------------

test('viewer.ready resolves with the starting state and starts events', async () => {
  const { bridge, calls } = setup({}, { outgoing: [out('1', { state: 'queued' })] });
  const init = (await bridge.handle('viewer.ready', {})) as Record<string, unknown>;
  assert.equal(init.apiVersion, 0);
  assert.deepEqual(init.context, { space: SPACE, topic: 'general' });
  assert.deepEqual(init.me, { did: ME });
  assert.deepEqual(init.grant, { collections: [MESSAGE], actions: ['read'] });
  assert.deepEqual(init.group, { space: SPACE, name: 'Hikers', memberCount: 3, topics: [{ slug: 'general', name: 'General', pinned: true }] });
  assert.deepEqual(init.theme, THEME);
  assert.equal(init.reduceMotion, false);
  assert.deepEqual(init.layout, { composerHeight: 0, keyboardHeight: 0 });
  assert.deepEqual(init.read, {});
  assert.equal(init.online, true);
  assert.deepEqual((init.pending as { id: string; state: string }[]).map((p) => [p.id, p.state]), [['1', 'queued']]);
  assert.equal(calls.onReady.length, 1);
});

test('viewer.log', async () => {
  const { bridge, calls } = setup();
  await bridge.handle('viewer.log', { level: 'warn', message: 'hi' });
  assert.deepEqual(calls.log, [['warn', 'hi']]);
  await rejects(bridge.handle('viewer.log', { level: 'debug', message: 'hi' }), 'InvalidRequest');
  await rejects(bridge.handle('viewer.log', { level: 'info', message: 'x'.repeat(2001) }), 'InvalidRequest');
});

test('records.list: the launch topic by default, newest first, with a cursor', async () => {
  const { bridge, calls } = setup({}, { pages: { first: { messages: [msg('b'), msg('a')], cursor: 'c1' } } });
  const res = (await bridge.handle('records.list', { collection: MESSAGE })) as { records: { rkey: string }[]; cursor?: string };
  assert.deepEqual(res.records.map((r) => r.rkey), ['b', 'a']);
  assert.equal(res.cursor, 'c1');
  assert.deepEqual(calls.fetchMessages[0][0], { topic: 'general', cursor: undefined, limit: undefined });
});

test('records.list: topic null is every topic; another topic, limit and cursor pass through', async () => {
  const { bridge, calls } = setup({}, { pages: { first: { messages: [] }, c1: { messages: [] } } });
  const res = await bridge.handle('records.list', { collection: [MESSAGE], topic: null });
  assert.deepEqual(res, { records: [] });
  await bridge.handle('records.list', { collection: MESSAGE, topic: 'trips', limit: 10, cursor: 'c1' });
  assert.deepEqual(calls.fetchMessages.map((c) => c[0]), [
    { topic: undefined, cursor: undefined, limit: undefined },
    { topic: 'trips', cursor: 'c1', limit: 10 },
  ]);
});

test('records.list: what the chat shows wins over the fetched copy', async () => {
  const shownEdit = msg('a', { text: 'edited, not confirmed yet' });
  const { bridge } = setup({}, { messages: [shownEdit], pages: { first: { messages: [msg('b'), msg('a')] } } });
  const res = (await bridge.handle('records.list', { collection: MESSAGE })) as { records: { value: { text: string } }[] };
  assert.deepEqual(res.records.map((r) => r.value.text), ['hello b', 'edited, not confirmed yet']);
});

test('records.list: author and subject filters', async () => {
  const mine = msg('m', { uri: uri(ME, 'm'), author: { did: ME, isMember: true } } as Partial<MessageView>);
  const { bridge, calls } = setup({}, { pages: { first: { messages: [mine, msg('a')], cursor: 'c' } } });
  const res = (await bridge.handle('records.list', { collection: MESSAGE, author: ME })) as { records: { rkey: string }[]; cursor?: string };
  assert.deepEqual(res.records.map((r) => r.rkey), ['m']);
  assert.equal(res.cursor, 'c', 'a filtered page still pages on');
  assert.deepEqual(await bridge.handle('records.list', { collection: MESSAGE, subject: [uri(ANN, 'a')] }), { records: [] });
  assert.equal(calls.fetchMessages.length, 1, 'chat messages have no subject: nothing fetched');
});

test('records.list: errors', async () => {
  const { bridge } = setup();
  await rejects(bridge.handle('records.list', { collection: 'com.example.poll' }), 'NotGranted');
  await rejects(bridge.handle('records.list', { collection: [MESSAGE, 'com.example.poll'] }), 'NotGranted');
  await rejects(bridge.handle('records.list', {}), 'InvalidRequest');
  await rejects(bridge.handle('records.list', { collection: [] }), 'InvalidRequest');
  await rejects(bridge.handle('records.list', { collection: MESSAGE, limit: 0 }), 'InvalidRequest');
  await rejects(bridge.handle('records.list', { collection: MESSAGE, limit: 101 }), 'InvalidRequest');
  await rejects(bridge.handle('records.list', { collection: MESSAGE, limit: 2.5 }), 'InvalidRequest');
  await rejects(bridge.handle('records.list', { collection: MESSAGE, topic: 7 }), 'InvalidRequest');
  await rejects(bridge.handle('records.list', { collection: MESSAGE, subject: Array(26).fill('x') }), 'InvalidRequest');
});

test('records.get: shown messages, then ones served from older pages', async () => {
  const old = msg('old');
  const { bridge } = setup({}, { pages: { c1: { messages: [old] } } });
  assert.equal(((await bridge.handle('records.get', { uri: uri(ANN, 'a') })) as { rkey: string }).rkey, 'a');
  await rejects(bridge.handle('records.get', { uri: old.uri }), 'NotFound');
  await bridge.handle('records.list', { collection: MESSAGE, cursor: 'c1' });
  assert.equal(((await bridge.handle('records.get', { uri: old.uri })) as { rkey: string }).rkey, 'old');
  await rejects(bridge.handle('records.get', { uri: `${SPACE}/${ANN}/com.example.poll/x` }), 'NotGranted');
  await rejects(bridge.handle('records.get', { uri: 'nope' }), 'InvalidRequest');
  await rejects(bridge.handle('records.get', {}), 'InvalidRequest');
});

test('records writes are NotGranted, chat messages included', async () => {
  const { bridge } = setup();
  await rejects(bridge.handle('records.create', { collection: MESSAGE, value: { text: 'x' } }), 'NotGranted');
  await rejects(bridge.handle('records.create', { collection: 'com.example.poll', value: {} }), 'NotGranted');
  await rejects(bridge.handle('records.update', { uri: uri(ME, 'x'), value: {} }), 'NotGranted');
  await rejects(bridge.handle('records.delete', { uri: uri(ME, 'x') }), 'NotGranted');
});

test('members.list and group.get', async () => {
  const { bridge } = setup();
  assert.deepEqual(await bridge.handle('members.list', {}), {
    members: [
      { did: ANN, handle: 'ann.bspoke.social', isMember: true, joinedAt: '2026-01-01T00:00:00Z', isOwner: true },
      { did: ME, handle: 'handle.invalid', displayName: 'Me', isMember: true, joinedAt: '2026-02-01T00:00:00Z', isOwner: false },
    ],
  });
  assert.equal(((await bridge.handle('group.get', {})) as { name: string }).name, 'Hikers');
});

test('reactions.add and remove go through the chat’s toggle, only when they change something', async () => {
  const liked = msg('b', { reactions: [{ emoji: '👍', count: 1, reactors: [{ did: ME, rkey: 'r' }] }] } as Partial<MessageView>);
  const { bridge, calls } = setup({}, { messages: [msg('a'), liked] });
  await bridge.handle('reactions.add', { subject: { uri: uri(ANN, 'a'), cid: 'cid-a' }, emoji: '👍' });
  await bridge.handle('reactions.add', { subject: { uri: liked.uri, cid: 'cid-b' }, emoji: '👍' }); // already
  await bridge.handle('reactions.remove', { subject: uri(ANN, 'a'), emoji: '🎉' }); // not there
  await bridge.handle('reactions.remove', { subject: liked.uri, emoji: '👍' });
  assert.deepEqual(calls.react.map(([m, e]) => [(m as MessageView).uri, e]), [
    [uri(ANN, 'a'), '👍'],
    [liked.uri, '👍'],
  ]);
});

test('reactions: errors', async () => {
  const { bridge } = setup({ react: () => 'Pick a single emoji.' });
  await rejects(bridge.handle('reactions.add', { subject: { uri: uri(ANN, 'a'), cid: 'c' }, emoji: 'ab' }), 'InvalidRequest');
  await rejects(bridge.handle('reactions.add', { subject: { uri: uri(ANN, 'zz'), cid: 'c' }, emoji: '👍' }), 'NotFound');
  await rejects(bridge.handle('reactions.add', { subject: uri(ANN, 'a'), emoji: '👍' }), 'InvalidRequest');
  await rejects(bridge.handle('reactions.add', { subject: { uri: uri(ANN, 'a') }, emoji: '👍' }), 'InvalidRequest');
  await rejects(bridge.handle('reactions.remove', { subject: uri(ANN, 'a') }), 'InvalidRequest');
});

test('sends.retry and sends.discard', async () => {
  const { bridge, calls } = setup({}, { outgoing: [out('1', { state: 'failed' }), out('2', { state: 'sending' }), out('3', { state: 'queued' })] });
  await bridge.handle('sends.retry', { id: '1' });
  await bridge.handle('sends.retry', { id: '3' });
  assert.deepEqual(calls.retry, [['1'], ['3']]);
  await rejects(bridge.handle('sends.retry', { id: '2' }), 'InvalidRequest');
  await rejects(bridge.handle('sends.retry', { id: '9' }), 'NotFound');
  await bridge.handle('sends.discard', { id: '1' });
  await rejects(bridge.handle('sends.discard', { id: '2' }), 'InvalidRequest');
  await rejects(bridge.handle('sends.discard', { id: '9' }), 'NotFound');
  await rejects(bridge.handle('sends.discard', {}), 'InvalidRequest');
});

test('composer.focus, setDraft and setVisible', async () => {
  const { bridge, calls } = setup();
  await bridge.handle('composer.focus', {});
  await bridge.handle('composer.setDraft', { text: '' });
  await bridge.handle('composer.setVisible', { visible: false });
  assert.deepEqual([calls.focus, calls.setDraft, calls.setVisible], [[[]], [['']], [[false]]]);
  await rejects(bridge.handle('composer.setDraft', { text: 5 }), 'InvalidRequest');
  await rejects(bridge.handle('composer.setVisible', { visible: 'no' }), 'InvalidRequest');
});

test('images.open: one record’s images, in the host’s viewer', async () => {
  const m = msg('a', { images: [{ cid: 'i1', mimeType: 'image/jpeg' }, { cid: 'i2', mimeType: 'image/gif' }] } as Partial<MessageView>);
  const { bridge, calls } = setup({}, { messages: [m, msg('b')] });
  const images = [
    { uri: m.uri, cid: 'i1', mimeType: 'image/jpeg' },
    { uri: m.uri, cid: 'i2', mimeType: 'image/gif' },
  ];
  await bridge.handle('images.open', { images, index: 1 });
  assert.equal(calls.openImages[0][0], m);
  assert.deepEqual(calls.openImages[0].slice(1), [images, 1]);
  await rejects(bridge.handle('images.open', { images, index: 2 }), 'InvalidRequest');
  await rejects(bridge.handle('images.open', { images: [], index: 0 }), 'InvalidRequest');
  await rejects(bridge.handle('images.open', { images: [{ ...images[0], cid: 'other' }], index: 0 }), 'InvalidRequest');
  await rejects(bridge.handle('images.open', { images: [{ ...images[0], uri: uri(ANN, 'b') }], index: 0 }), 'InvalidRequest');
  await rejects(bridge.handle('images.open', { images: [{ ...images[0], uri: uri(ANN, 'zz') }], index: 0 }), 'NotFound');
});

test('blobs.get: one of a readable record’s images, as a data: URL', async () => {
  const m = msg('a', { images: [{ cid: 'i1', mimeType: 'image/gif' }, { cid: 'gone', mimeType: 'image/jpeg' }, { cid: 'net', mimeType: 'image/jpeg' }] } as Partial<MessageView>);
  const { bridge, calls } = setup({}, { messages: [m] });
  assert.deepEqual(await bridge.handle('blobs.get', { uri: m.uri, cid: 'i1' }), { dataUrl: 'data:image/gif;base64,QUJD', mimeType: 'image/gif' });
  assert.deepEqual(calls.blob[0].slice(1), ['i1', 'image/gif'], 'the MIME type comes from the record, not the viewer');
  await rejects(bridge.handle('blobs.get', { uri: m.uri, cid: 'other' }), 'NotFound');
  await rejects(bridge.handle('blobs.get', { uri: m.uri, cid: 'gone' }), 'NotFound');
  await rejects(bridge.handle('blobs.get', { uri: m.uri, cid: 'net' }), 'InternalError');
  await rejects(bridge.handle('blobs.get', { uri: uri(ANN, 'zz'), cid: 'i1' }), 'NotFound');
  await rejects(bridge.handle('blobs.get', { uri: `${SPACE}/${ANN}/com.example.poll/x`, cid: 'i1' }), 'NotGranted');
  await rejects(bridge.handle('blobs.get', { uri: m.uri }), 'InvalidRequest');
});

test('menu.open', async () => {
  const { bridge, calls } = setup();
  await bridge.handle('menu.open', { uri: uri(ANN, 'b') });
  assert.equal((calls.openMenu[0][0] as MessageView).uri, uri(ANN, 'b'));
  await rejects(bridge.handle('menu.open', { uri: uri(ANN, 'zz') }), 'NotFound');
});

test('links.open asks the host; only http and https', async () => {
  let answer = true;
  const { bridge, calls } = setup({ openLink: async (u) => (calls_.push(u), answer) });
  const calls_: string[] = [];
  assert.deepEqual(await bridge.handle('links.open', { url: 'https://example.com/a b' }), { opened: true });
  answer = false;
  assert.deepEqual(await bridge.handle('links.open', { url: 'http://example.com' }), { opened: false });
  assert.deepEqual(calls_, ['https://example.com/a%20b', 'http://example.com/']);
  await rejects(bridge.handle('links.open', { url: 'javascript:alert(1)' }), 'InvalidRequest');
  await rejects(bridge.handle('links.open', { url: 'social.bspoke://settings' }), 'InvalidRequest');
  await rejects(bridge.handle('links.open', { url: '/relative' }), 'InvalidRequest');
  assert.equal(calls.openLink, undefined);
});

test('methods for later releases are Unsupported, and so are unknown ones', async () => {
  const { bridge } = setup();
  for (const m of ['read.mark', 'composer.attachRecord', 'composer.addMenuItem', 'composer.removeMenuItem', 'viewers.open', 'session.token']) {
    await rejects(bridge.handle(m, {}), 'Unsupported');
  }
});

test('params must be an object', async () => {
  const { bridge } = setup();
  await rejects(bridge.handle('group.get', []), 'InvalidRequest');
  await rejects(bridge.handle('group.get', 'x'), 'InvalidRequest');
  assert.ok(await bridge.handle('group.get', undefined), 'missing params are {}');
});

test('records.list offline: the chat’s messages, as one page, for the launch topic’s first page only', async () => {
  const offline = { fetchMessages: () => Promise.reject(new Error('no connection')), online: () => false };
  const { bridge } = setup(offline, { messages: [msg('b'), msg('a')] });
  const res = (await bridge.handle('records.list', { collection: MESSAGE, limit: 1 })) as { records: { rkey: string }[]; cursor?: string };
  assert.deepEqual(res.records.map((r) => r.rkey), ['b']);
  assert.equal(res.cursor, undefined);
  await rejects(bridge.handle('records.list', { collection: MESSAGE, cursor: 'c' }), 'InternalError');
  await rejects(bridge.handle('records.list', { collection: MESSAGE, topic: 'trips' }), 'InternalError');
  const empty = setup(offline, { messages: [] });
  await rejects(empty.bridge.handle('records.list', { collection: MESSAGE }), 'InternalError');
});

test('forget: records served from older pages, matched, for delete events', async () => {
  const bob = 'did:plc:bob';
  const old1 = msg('o1', { uri: uri(bob, 'o1'), author: { did: bob, isMember: true } } as Partial<MessageView>);
  const old2 = msg('o2');
  const { bridge } = setup({}, { pages: { c1: { messages: [old1, old2] } } });
  await bridge.handle('records.list', { collection: MESSAGE, cursor: 'c1' });
  assert.deepEqual(bridge.forget((m) => m.author.did === bob), [old1.uri]);
  assert.deepEqual(bridge.forget((m) => m.author.did === bob), [], 'forgotten once');
  await rejects(bridge.handle('records.get', { uri: old1.uri }), 'NotFound');
  assert.equal(((await bridge.handle('records.get', { uri: old2.uri })) as { rkey: string }).rkey, 'o2');
});

test('viewer.ready: the launch context carries focus when given', async () => {
  const uri = 'at://did:plc:me/social.bspoke.chat.message/x1';
  const { bridge } = setup({ focus: uri });
  const init = (await bridge.handle('viewer.ready', {})) as { context: { focus?: string } };
  assert.equal(init.context.focus, uri);
  const plain = (await setup().bridge.handle('viewer.ready', {})) as { context: { focus?: string } };
  assert.equal('focus' in plain.context, false);
});

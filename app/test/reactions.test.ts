/// <reference types="node" />
// Run with `npm test` in app/ (Node's test runner; no React Native needed).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { MessageView } from '../src/lib/api.ts';
import { isMine, planToggle, reactionKey, settle, withWanted, type ReactOp, type Wanted } from '../src/lib/reactions.ts';

const me = 'did:plc:me';
const you = 'did:plc:you';
const uri = 'at:space/x/social.bspoke.group/main/did:plc:you/social.bspoke.chat.message/3m';

function msg(reactions?: MessageView['reactions']): MessageView {
  return {
    uri,
    cid: 'bafycid',
    author: { did: you, isMember: true },
    text: 'hi',
    topic: 'general',
    createdAt: '2026-12-13T10:00:00.000Z',
    sentAt: '2026-12-13T10:00:00.000Z',
    reactions,
  } as MessageView;
}

const wantedOf = (...ws: Wanted[]) => new Map(ws.map((w) => [reactionKey(w.uri, w.emoji), w]));
const summary = (m: MessageView) => (m.reactions ?? []).map((r) => `${r.emoji}${r.count}`).join(' ');

test('react: a create is queued and shown at once', () => {
  const m = msg([{ emoji: '👍', count: 1, reactors: [{ did: you, rkey: 'y1' }] }]);
  const { wanted, ops } = planToggle(m, m, '👍', me, [], 'k1');
  assert.deepEqual(ops.map((o) => `${o.kind}:${o.rkey}`), ['create:k1']);
  assert.equal(ops[0].cid, 'bafycid');
  const shown = withWanted(m, me, wantedOf(wanted));
  assert.equal(summary(shown), '👍2');
  assert.ok(isMine(shown, '👍', me));
  // A new emoji is added at the end.
  const party = planToggle(shown, m, '🎉', me, ops, 'k2');
  assert.equal(summary(withWanted(m, me, wantedOf(wanted, party.wanted))), '👍2 🎉1');
});

test('take back before the create went out: nothing is sent', () => {
  const m = msg();
  const on = planToggle(m, m, '🎉', me, [], 'k1');
  const shown = withWanted(m, me, wantedOf(on.wanted));
  const off = planToggle(shown, m, '🎉', me, on.ops, 'k2');
  assert.deepEqual(off.ops, []);
  assert.equal(summary(withWanted(m, me, wantedOf(off.wanted))), '');
});

test('take back after the create may have reached the PDS: it is deleted, in order', () => {
  const m = msg();
  const on = planToggle(m, m, '🎉', me, [], 'k1');
  const started: ReactOp[] = on.ops.map((o) => ({ ...o, started: true }));
  const shown = withWanted(m, me, wantedOf(on.wanted));
  const off = planToggle(shown, m, '🎉', me, started, 'k2');
  assert.deepEqual(off.ops.map((o) => `${o.kind}:${o.rkey}`), ['create:k1', 'delete:k1']);
});

test('take back after the create was sent but before the backend shows it: it is deleted', () => {
  const m = msg();
  const on = planToggle(m, m, '🎉', me, [], 'k1');
  // The create went out and left the queue; the backend hasn't indexed it.
  const shown = withWanted(m, me, wantedOf(on.wanted));
  const off = planToggle(shown, m, '🎉', me, [], 'k2');
  assert.deepEqual(off.ops.map((o) => `${o.kind}:${o.rkey}`), ['delete:k1']);
});

test('take back a confirmed reaction, including a duplicate from another phone', () => {
  const m = msg([{ emoji: '🎉', count: 2, reactors: [{ did: you, rkey: 'y1' }, { did: me, rkey: 'a' }, { did: me, rkey: 'b' }] }]);
  // The backend lists both of my records (two phones) and counts me once:
  // taking it back deletes both.
  const both = m;
  const off = planToggle(both, both, '🎉', me, [], 'k');
  assert.deepEqual(off.ops.map((o) => `${o.kind}:${o.rkey}`), ['delete:a', 'delete:b']);
  assert.equal(summary(withWanted(m, me, wantedOf(off.wanted))), '🎉1');
  // Tapping again while the deletes are queued doesn't queue them twice.
  const again = planToggle(withWanted(m, me, wantedOf(off.wanted)), m, '🎉', me, off.ops, 'k3');
  assert.deepEqual(again.ops.map((o) => `${o.kind}:${o.rkey}`), ['delete:a', 'delete:b', 'create:k3']);
});

test('settle: drops what the backend shows, but not while writes are queued', () => {
  const on = planToggle(msg(), msg(), '🎉', me, [], 'k1');
  const wanted = wantedOf(on.wanted);
  const confirmed = msg([{ emoji: '🎉', count: 1, reactors: [{ did: me, rkey: 'k1' }] }]);
  assert.equal(settle(wanted, [msg()], me, []), wanted, 'not there yet: kept (same map)');
  assert.equal(settle(wanted, [confirmed], me, on.ops).size, 1, 'a write still queued: kept');
  assert.equal(settle(wanted, [confirmed], me, []).size, 0, 'confirmed and nothing queued: dropped');
});

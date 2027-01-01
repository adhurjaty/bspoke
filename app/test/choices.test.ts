import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLASSIC, choiceKey, choose, chosenViewer, merge, stored, viewerOptions } from '../src/viewer-host/choices.ts';

const S = 'at:space/did:plc:g/social.bspoke.group/main';
const known = ['default', 'newest-first'];

test('viewerOptions: the built-ins in order, then Classic', () => {
  assert.deepEqual(viewerOptions([{ id: 'default', name: 'Default' }, { id: 'newest-first', name: 'Newest first' }]).map((o) => o.id), ['default', 'newest-first', CLASSIC]);
});

test('chosenViewer: the choice if known, else the default', () => {
  const choices = { [choiceKey(S, 'general')]: 'newest-first', [choiceKey(S, 'carpools')]: CLASSIC, [choiceKey(S, 'summit')]: 'from-a-newer-app' };
  assert.equal(chosenViewer(choices, S, 'general', known), 'newest-first');
  assert.equal(chosenViewer(choices, S, 'carpools', known), CLASSIC);
  assert.equal(chosenViewer(choices, S, 'summit', known), 'default');
  assert.equal(chosenViewer(choices, S, 'none', known), 'default');
});

test('stored: the default is sent as no choice', () => {
  assert.equal(stored('default'), undefined);
  assert.equal(stored(CLASSIC), CLASSIC);
});

test('choose and merge: unsent changes win over the last fetch until sent', () => {
  let s = { choices: {}, pending: {} };
  s = choose(s, S, 'general', CLASSIC);
  s = choose(s, S, 'carpools', 'default');
  assert.deepEqual(s.choices, { [choiceKey(S, 'general')]: CLASSIC });
  assert.deepEqual(s.pending, { [choiceKey(S, 'general')]: CLASSIC, [choiceKey(S, 'carpools')]: null });
  const server = [
    { space: S, topic: 'general', viewer: 'newest-first' },
    { space: S, topic: 'carpools', viewer: 'newest-first' },
    { space: S, topic: 'summit', viewer: CLASSIC },
  ];
  assert.deepEqual(merge(server, s.pending), { [choiceKey(S, 'general')]: CLASSIC, [choiceKey(S, 'summit')]: CLASSIC });
  assert.deepEqual(merge(server, {}), { [choiceKey(S, 'general')]: 'newest-first', [choiceKey(S, 'carpools')]: 'newest-first', [choiceKey(S, 'summit')]: CLASSIC });
});

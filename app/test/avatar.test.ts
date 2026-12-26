/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AVATAR_COLORS, AVATAR_TEXT, avatarColor, contrast, firstGrapheme, initials } from '../src/lib/avatar.ts';

test('one word: its first two characters', () => {
  assert.equal(initials('Organizers'), 'OR');
  assert.equal(initials('é'), 'É');
});

test('two or more words: the first two words', () => {
  assert.equal(initials('Book club'), 'BC');
  assert.equal(initials('  weekend   hikers crew '), 'WH');
  assert.equal(initials('Sci-fi corner'), 'SF');
});

test('people get one initial', () => {
  assert.equal(initials('anil', 1), 'A');
  assert.equal(initials('Book club', 1), 'B');
});

test('a handle uses its first label', () => {
  assert.equal(initials('s1a.bspoke.social'), 'S1');
  assert.equal(initials('@alice.bsky.social', 1), 'A');
});

test('emoji: the emoji alone, kept whole', () => {
  assert.equal(initials('🎉 Party people'), '🎉');
  assert.equal(initials('👍🏽 crew'), '👍🏽');
  assert.equal(initials('👩‍👩‍👧 Family'), '👩‍👩‍👧');
  assert.equal(initials('🇯🇵 trip'), '🇯🇵');
  assert.equal(initials('Hikers 🥾'), 'H'); // a second word that isn't a letter is skipped
});

test('nothing usable', () => {
  assert.equal(initials('   '), '?');
  assert.equal(initials('-'), '?');
});

test('firstGrapheme keeps combining marks', () => {
  assert.equal(firstGrapheme('éclair'), 'é');
  assert.equal(firstGrapheme('1️⃣ one'), '1️⃣');
});

test('the same ID always gets the same colour, from the set', () => {
  const space = 'at:space/did:plc:abc/social.bspoke.group/main';
  assert.equal(avatarColor(space), avatarColor(space));
  assert.ok((AVATAR_COLORS as readonly string[]).includes(avatarColor(space)));
  // Different IDs spread over the set.
  const seen = new Set(Array.from({ length: 64 }, (_, i) => avatarColor(`did:plc:${i}`)));
  assert.ok(seen.size >= 6, `only ${seen.size} colours used`);
});

test('white text passes AA on every colour', () => {
  for (const c of AVATAR_COLORS) assert.ok(contrast(c, AVATAR_TEXT) >= 4.5, `${c}: ${contrast(c, AVATAR_TEXT)}`);
});

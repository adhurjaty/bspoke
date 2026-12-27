/// <reference types="node" />
// Run with `npm test` in app/ (Node's test runner; no React Native needed).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { centredSquare } from '../src/lib/image-format.ts';
import { personName, personNameWithHandle, shortName } from '../src/lib/names.ts';

const did = 'did:plc:alice0000000000000000000';

test('people are named by alias, then handle, then DID', () => {
  assert.equal(personName({ did, handle: 'alice.bspoke.social', displayName: 'Alice' }), 'Alice');
  assert.equal(personName({ did, handle: 'alice.bspoke.social' }), '@alice.bspoke.social');
  assert.equal(personName({ did, displayName: '' }), did);
  assert.equal(personNameWithHandle({ did, handle: 'alice.bspoke.social', displayName: 'Alice' }), 'Alice (@alice.bspoke.social)');
  assert.equal(personNameWithHandle({ did, displayName: 'Alice' }), 'Alice'); // no verified handle to show
  assert.equal(personNameWithHandle({ did, handle: 'alice.bspoke.social' }), '@alice.bspoke.social');
  assert.equal(shortName('Al 🌱', 'alice.bspoke.social'), 'Al 🌱');
  assert.equal(shortName('', 'alice.bspoke.social'), 'alice');
  assert.equal(shortName(undefined, null), 'You');
});

test('icons are cropped to the centred square', () => {
  assert.deepEqual(centredSquare(1000, 600), { originX: 200, originY: 0, width: 600, height: 600 });
  assert.deepEqual(centredSquare(600, 1001), { originX: 0, originY: 200, width: 600, height: 600 });
  assert.deepEqual(centredSquare(512, 512), { originX: 0, originY: 0, width: 512, height: 512 });
});

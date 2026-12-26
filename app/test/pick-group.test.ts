/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pickGroup } from '../src/lib/pick-group.ts';

const a = { space: 'at:space/a' };
const b = { space: 'at:space/b' };

test('opens the last group while it is still yours', () => {
  assert.equal(pickGroup([a, b], b.space), b);
});

test('falls back to the first group when the last one is gone', () => {
  assert.equal(pickGroup([a, b], 'at:space/left'), a);
  assert.equal(pickGroup([b], undefined), b);
});

test('has nothing to open without groups', () => {
  assert.equal(pickGroup([], a.space), null);
});

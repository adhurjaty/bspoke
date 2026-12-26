/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { locate } from '../src/lib/locate.ts';

const groups = [
  { space: 'g1', subgroups: [{ space: 's1' }] },
  { space: 'g2' },
];

test('a top-level group opens on its own', () => {
  assert.deepEqual(locate(groups, 'g2'), { top: 'g2' });
});

test('a subgroup opens over its group', () => {
  assert.deepEqual(locate(groups, 's1'), { top: 'g1', sub: 's1' });
});

test('a space that is not yours is not found', () => {
  assert.equal(locate(groups, 'other'), null);
});

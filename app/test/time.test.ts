/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ago, feedTime } from '../src/lib/time.ts';

// Local times, so the day boundaries hold in any time zone.
const now = new Date(2026, 11, 26, 15, 0).getTime();
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();

test('ago rounds to minutes, hours and days', () => {
  assert.equal(ago(at(26, 14, 55), now), '5m');
  assert.equal(ago(at(26, 12), now), '3h');
  assert.equal(ago(at(24, 15), now), '2d');
});

test('feedTime: minutes, then hours today', () => {
  assert.equal(feedTime(at(26, 15), now), 'now');
  assert.equal(feedTime(at(26, 14, 22), now), '38m');
  assert.equal(feedTime(at(26, 1), now), '14h');
});

test('feedTime: yesterday, then the date', () => {
  assert.equal(feedTime(at(25, 23), now), 'Yesterday');
  assert.equal(feedTime(at(25, 0, 5), now), 'Yesterday');
  assert.notEqual(feedTime(at(24, 23), now), 'Yesterday');
  assert.match(feedTime(at(24, 23), now), /24/);
});

// Image layout in a bubble and service-auth token expiry (M8 T6).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { IMAGES_GAP, layoutImages, ratioOf } from '../src/lib/image-layout.ts';
import { tokenExpiry } from '../src/lib/jwt.ts';

test('one image is as tall as its aspect ratio says, within limits', () => {
  assert.deepEqual(layoutImages([4 / 3], 240), [{ width: 240, height: 180 }]);
  assert.deepEqual(layoutImages([3 / 4], 240), [{ width: 240, height: 320 }]);
  assert.deepEqual(layoutImages([undefined], 240), [{ width: 240, height: 240 }]);
  // A panorama and a long screenshot are cropped.
  assert.deepEqual(layoutImages([5], 240), [{ width: 240, height: 120 }]);
  assert.deepEqual(layoutImages([0.2], 240), [{ width: 240, height: 320 }]);
});

test('several images make square tiles two to a row', () => {
  const half = (240 - IMAGES_GAP) / 2;
  assert.deepEqual(layoutImages([1, 2], 240), [{ width: half, height: half }, { width: half, height: half }]);
  assert.equal(layoutImages([1, 1, 1, 1], 240).every((t) => t.width === half && t.height === half), true);
  // A third image spans the row under the first two.
  assert.deepEqual(layoutImages([1, 1, 1], 240)[2], { width: 240, height: half });
  assert.deepEqual(layoutImages([], 240), []);
});

test('ratioOf ignores missing or zero sizes', () => {
  assert.equal(ratioOf({ width: 2048, height: 1536 }), 2048 / 1536);
  assert.equal(ratioOf(undefined), undefined);
  assert.equal(ratioOf({ width: 0, height: 10 }), undefined);
});

test('tokenExpiry reads a JWT exp claim', () => {
  const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = (claims: object) => `${b64url({ alg: 'ES256K' })}.${b64url(claims)}.sig`;
  assert.equal(tokenExpiry(jwt({ exp: 1_800_000_000, lxm: 'x' })), 1_800_000_000_000);
  assert.equal(tokenExpiry(jwt({ lxm: 'x' })), null);
  assert.equal(tokenExpiry('not a token'), null);
  assert.equal(tokenExpiry('a.%%%.c'), null);
});

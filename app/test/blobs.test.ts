/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dataUrl, isCid, toBase64, toPrune } from '../src/viewer-host/blobs.ts';

test('isCid takes base32 CIDs only (they name cache files)', () => {
  assert.ok(isCid('bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku'));
  assert.equal(isCid('../../etc/passwd'), false);
  assert.equal(isCid('bafkrei/../x'), false);
  assert.equal(isCid('QmShort'), false);
  assert.equal(isCid(''), false);
});

test('toPrune drops the oldest until under the cap, never the one kept', () => {
  const e = (name: string, size: number, modified: number) => ({ name, size, modified });
  const entries = [e('new', 40, 3), e('old', 30, 1), e('mid', 30, 2)];
  assert.deepEqual(toPrune(entries, 100, 'new'), []);
  assert.deepEqual(toPrune(entries, 70, 'new'), ['old']);
  assert.deepEqual(toPrune(entries, 40, 'new'), ['old', 'mid']);
  assert.deepEqual(toPrune([e('old', 90, 1), e('new', 20, 2)], 50, 'old'), ['new'], 'the kept one stays even if oldest');
});

test('toBase64 matches Buffer, across chunk boundaries', () => {
  for (const n of [0, 1, 2, 3, 0x8000, 0x8001, 100_000]) {
    const bytes = new Uint8Array(n).map((_, i) => (i * 31 + 7) & 0xff);
    assert.equal(toBase64(bytes), Buffer.from(bytes).toString('base64'), `n=${n}`);
  }
  assert.equal(dataUrl('image/png', new Uint8Array([65, 66, 67])), 'data:image/png;base64,QUJD');
});

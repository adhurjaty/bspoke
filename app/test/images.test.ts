/// <reference types="node" />
// Run with `npm test` in app/ (Node's test runner; no React Native needed).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { jsonToLex, lexToJson } from '@atproto/lex';
import { social } from '@bspoke/lexicons';

import { fitWithin, imagesSummary, megabytes, sniff } from '../src/lib/image-format.ts';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));

test('sniff tells sendable formats apart', () => {
  assert.deepEqual(sniff(bytes('GIF89a', [1, 0, 1, 0])), { mimeType: 'image/gif', animated: true });
  assert.deepEqual(sniff(bytes('GIF87a')), { mimeType: 'image/gif', animated: true });
  assert.deepEqual(sniff(bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a])), { mimeType: 'image/png', animated: false });
  assert.deepEqual(sniff(bytes([0xff, 0xd8, 0xff, 0xe0])), { mimeType: 'image/jpeg', animated: false });
  // WebP: lossy (VP8 ), and extended (VP8X) with and without the animation flag.
  assert.deepEqual(sniff(bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8 ', [0, 0, 0, 0, 0])), { mimeType: 'image/webp', animated: false });
  assert.deepEqual(sniff(bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8X', [10, 0, 0, 0, 0x02])), { mimeType: 'image/webp', animated: true });
  assert.deepEqual(sniff(bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8X', [10, 0, 0, 0, 0x10])), { mimeType: 'image/webp', animated: false });
  assert.deepEqual(sniff(bytes([0, 0, 0, 24], 'ftypheic')), { mimeType: 'image/heic', animated: false });
  assert.deepEqual(sniff(bytes([0, 0, 0, 24], 'ftypmif1')), { mimeType: 'image/heic', animated: false });
  assert.deepEqual(sniff(bytes([0, 0, 0, 24], 'ftypavif')), { mimeType: 'image/avif', animated: false });
  // Not images, or not ones the app sends.
  assert.equal(sniff(bytes('<svg xmlns=')), null);
  assert.equal(sniff(bytes([0, 0, 0, 24], 'ftypmp42')), null);
  assert.equal(sniff(bytes('GIF')), null);
  assert.equal(sniff(new Uint8Array()), null);
});

test('fitWithin keeps the long side at most 2048 px', () => {
  assert.equal(fitWithin(2048, 1536), null);
  assert.equal(fitWithin(640, 480), null);
  assert.deepEqual(fitWithin(4032, 3024), { width: 2048, height: 1536 });
  assert.deepEqual(fitWithin(3024, 4032), { width: 1536, height: 2048 });
  assert.deepEqual(fitWithin(10000, 3), { width: 2048, height: 1 });
});

test('megabytes', () => {
  assert.equal(megabytes(2_000_000), '2.0 MB');
  assert.equal(megabytes(1_720_000), '1.7 MB');
});

// chat.ts's write relies on this: a parsed record holds blob CIDs as CID
// objects, which JSON.stringify writes as {"/": cid}; lexToJson gives the
// {"$link": cid} the PDS expects.
test('image embeds serialize with $link', () => {
  const m = social.bspoke.chat.message;
  const cid = 'bafkreifriqxilmb33sxwnxcyy6v3tb2f3utipwddkc7jukmkdwjyfleetm';
  const record = m.$parse({
    $type: m.$type,
    text: '',
    topic: 'general',
    createdAt: new Date().toISOString(),
    embeds: [
      {
        $type: 'social.bspoke.chat.message#imageEmbed',
        image: jsonToLex({ $type: 'blob', ref: { $link: cid }, mimeType: 'image/gif', size: 43 }),
        aspectRatio: { width: 1, height: 1 },
      },
    ],
  });
  const json = JSON.parse(JSON.stringify(lexToJson(record)));
  assert.deepEqual(json.embeds[0].image, { $type: 'blob', ref: { $link: cid }, mimeType: 'image/gif', size: 43 });
  assert.match(JSON.stringify(record), /"\/":/); // why write can't skip lexToJson
});

test('imagesSummary says what a message holds, like the push body', () => {
  const jpeg = { mimeType: 'image/jpeg' };
  const gif = { mimeType: 'image/gif' };
  assert.equal(imagesSummary(undefined), '');
  assert.equal(imagesSummary([]), '');
  assert.equal(imagesSummary([jpeg]), 'Photo');
  assert.equal(imagesSummary([gif]), 'GIF');
  assert.equal(imagesSummary([gif, gif]), '2 GIFs');
  assert.equal(imagesSummary([jpeg, gif]), '2 photos');
});

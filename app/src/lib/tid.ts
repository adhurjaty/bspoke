// Record keys in atproto's TID format: microseconds since 1970 and a clock
// ID, in sortable base 32 (13 characters). Chosen by the app for each
// message, so a send can be retried without making a second message: the
// PDS refuses a key that already exists.

const S32 = '234567abcdefghijklmnopqrstuvwxyz';
const CLOCK = BigInt(Math.floor(Math.random() * 1024));
let last = 0;

/** A new TID, later than any this app made before. */
export function nextTid(now = Date.now()): string {
  let us = now * 1000;
  if (us <= last) us = last + 1;
  last = us;
  let n = (BigInt(us) << BigInt(10)) | CLOCK;
  let s = '';
  for (let i = 0; i < 13; i++) {
    s = S32[Number(n & BigInt(31))] + s;
    n >>= BigInt(5);
  }
  return s;
}

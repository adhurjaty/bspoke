/**
 * Avatars without pictures: initials on a colour picked from an ID (a
 * group's space or a person's DID), so the same group or person gets the
 * same colour on every screen and platform.
 */

/** White text passes WCAG AA (4.5:1) on each; a test checks. */
export const AVATAR_COLORS = [
  '#5B5BD6', // indigo
  '#0D7D70', // teal
  '#C2410C', // orange
  '#8E4EC6', // purple
  '#B4234D', // crimson
  '#1F6FB5', // blue
  '#3E7B27', // green
  '#9A5B13', // brown
] as const;

export const AVATAR_TEXT = '#FFFFFF';

/** The colour for id: FNV-1a over its UTF-16 code units, so it never changes. */
export function avatarColor(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return AVATAR_COLORS[(h >>> 0) % AVATAR_COLORS.length];
}

// Code points that join the one before into a single character on screen:
// combining marks, variation selectors, skin tones, the keycap, tag
// characters (subdivision flags), and whatever follows a zero-width joiner.
const ZWJ = 0x200d;
function extends_(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    cp === 0x20e3 ||
    (cp >= 0xe0020 && cp <= 0xe007f)
  );
}
const regional = (cp: number) => cp >= 0x1f1e6 && cp <= 0x1f1ff;

/**
 * The first user-visible character of s. Hermes has no Intl.Segmenter, so
 * this covers what names realistically start with: letters with accents,
 * emoji with skin tones or joiners, flags and keycaps.
 */
export function firstGrapheme(s: string): string {
  const cps = Array.from(s);
  if (cps.length === 0) return '';
  let n = 1;
  const first = cps[0].codePointAt(0)!;
  if (regional(first) && cps[1] && regional(cps[1].codePointAt(0)!)) n = 2;
  while (n < cps.length) {
    const cp = cps[n].codePointAt(0)!;
    if (extends_(cp)) n++;
    else if (cp === ZWJ && n + 1 < cps.length) n += 2;
    else break;
  }
  return cps.slice(0, n).join('');
}

const LETTER_OR_DIGIT = /^[\p{L}\p{N}]/u;

/**
 * Up to max initials for a name. Words split at spaces, hyphens, dots and
 * underscores; with one word, its first two characters. A name starting
 * with an emoji or symbol shows just that. A handle uses its first label
 * ("alice.bsky.social" is "alice").
 */
export function initials(name: string, max: 1 | 2 = 2): string {
  let s = name.trim().replace(/^@/, '');
  if (/^[^\s]+\.[^\s]+$/.test(s)) s = s.split('.')[0]; // a handle
  const words = s.split(/[\s\-_.]+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = firstGrapheme(words[0]);
  if (!LETTER_OR_DIGIT.test(first)) return first;
  if (max === 1) return first.toUpperCase();
  const second =
    words.length > 1 ? firstGrapheme(words[1]) : firstGrapheme(words[0].slice(first.length));
  return (first + (LETTER_OR_DIGIT.test(second) ? second : '')).toUpperCase();
}

/** WCAG contrast ratio of two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

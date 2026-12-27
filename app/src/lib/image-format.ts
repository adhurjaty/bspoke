// Image limits and format checks for sending photos and GIFs (M8, M6-D3).
// No native imports, so the tests can run these in Node.

/** The lexicon's limit for one image (imageEmbed's maxSize). */
export const MAX_IMAGE_BYTES = 2_000_000;
/** Images per message (the lexicon allows 10; the app sends up to 4). */
export const MAX_IMAGES = 4;
/** Photos are resized to at most this many pixels on the long side. */
export const MAX_PHOTO_EDGE = 2048;
/** JPEG quality for photos, and a lower one if that's still over the limit. */
export const PHOTO_QUALITY = 0.8;
export const PHOTO_QUALITY_SMALLER = 0.6;

/**
 * What a file's first bytes say it is. GIFs and animated WebP are sent as
 * they are (re-encoding would lose the animation); anything else that's an
 * image becomes a JPEG.
 */
export type Sniffed = { mimeType: string; animated: boolean };

/** Reads the format from a file's first 32 bytes; null if it isn't an image the app sends. */
export function sniff(b: Uint8Array): Sniffed | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return { mimeType: 'image/gif', animated: true };
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === 'PNG') return { mimeType: 'image/png', animated: false };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mimeType: 'image/jpeg', animated: false };
  if (b.length >= 16 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    // An extended WebP (VP8X) sets bit 1 of its flags when it's animated.
    const animated = ascii(12, 16) === 'VP8X' && b.length >= 21 && (b[20] & 0x02) !== 0;
    return { mimeType: 'image/webp', animated };
  }
  if (b.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (brand === 'avif' || brand === 'avis') return { mimeType: 'image/avif', animated: false };
    if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return { mimeType: 'image/heic', animated: false };
  }
  return null;
}

/** The size to resize to so the long side is at most max, or null if it already fits. */
export function fitWithin(width: number, height: number, max = MAX_PHOTO_EDGE): { width: number; height: number } | null {
  const long = Math.max(width, height);
  if (long <= max) return null;
  const scale = max / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** "1.7 MB", for limits and errors. */
export function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * What a message with no text holds, for Home, sheet titles and reports:
 * "Photo", "2 photos", "GIF" or "2 GIFs" ("" with no images). The backend's
 * push body says the same (push.imagesLabel).
 */
export function imagesSummary(images: { mimeType: string }[] | undefined): string {
  const n = images?.length ?? 0;
  if (n === 0) return '';
  const gifs = images!.filter((i) => i.mimeType === 'image/gif').length;
  if (gifs === n) return n === 1 ? 'GIF' : `${n} GIFs`;
  return n === 1 ? 'Photo' : `${n} photos`;
}

/** The side group icons are sent at (M8-D6). */
export const ICON_SIDE = 512;

/** The centred square of a w × h image, for cropping it into an icon. */
export function centredSquare(w: number, h: number): { originX: number; originY: number; width: number; height: number } {
  const side = Math.min(w, h);
  return { originX: Math.floor((w - side) / 2), originY: Math.floor((h - side) / 2), width: side, height: side };
}

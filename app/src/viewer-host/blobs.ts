// The pure parts of the viewer blob cache (M11 T4, lib/blob-cache.ts):
// naming files by CID, choosing what to drop over the size cap, and data URLs.

/** About 50 MB of images; the oldest go first past this. */
export const BLOB_CACHE_CAP = 50 * 1024 * 1024;

/** A CID as the backend writes it (base32, lowercase), safe as a file name. */
export function isCid(cid: string): boolean {
  return /^b[a-z2-7]{20,120}$/.test(cid);
}

export type CacheEntry = { name: string; size: number; modified: number };

/**
 * The files to delete to bring the cache under `cap`, oldest first. `keep` is
 * the one just written, never dropped.
 */
export function toPrune(entries: CacheEntry[], cap: number, keep?: string): string[] {
  let total = entries.reduce((n, e) => n + e.size, 0);
  const drop: string[] = [];
  for (const e of [...entries].sort((a, b) => a.modified - b.modified)) {
    if (total <= cap) break;
    if (e.name === keep) continue;
    drop.push(e.name);
    total -= e.size;
  }
  return drop;
}

const CHUNK = 0x8000;

/** Base64 of bytes, in chunks (String.fromCharCode takes only so many arguments). */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function dataUrl(mimeType: string, bytes: Uint8Array): string {
  return `data:${mimeType};base64,${toBase64(bytes)}`;
}

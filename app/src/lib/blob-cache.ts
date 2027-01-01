// Message images for web viewers (M11 T4): `blobs.get` hands a viewer an
// image's bytes as a data: URL. Fetched once through getImage with service
// auth, then kept on disk by CID (its content's hash, so a file never goes
// stale), so a channel reopened offline still draws its images. The cache
// lives in the system's cache directory, which the OS may clear, and is held
// under BLOB_CACHE_CAP by dropping the oldest files.

import { Directory, File, Paths } from 'expo-file-system';

import { ApiError, cachedServiceAuth, imageUrl, timed } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { BLOB_CACHE_CAP, dataUrl, isCid, toPrune } from '@/viewer-host/blobs';

const GET_IMAGE = 'social.bspoke.chat.getImage';
// Images are up to 2 MB; allow a slow connection.
const FETCH_TIMEOUT_MS = 30_000;

let dir: Directory | null = null;
function cacheDir(): Directory {
  if (!dir) {
    dir = new Directory(Paths.cache, 'viewer-blobs');
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

const fetching = new Map<string, Promise<Uint8Array>>();

async function download(session: AppSession, message: string, cid: string): Promise<Uint8Array> {
  const { token } = await cachedServiceAuth(session, GET_IMAGE);
  return timed(async (signal) => {
    const res = await fetch(imageUrl(message, cid), { headers: { authorization: `Bearer ${token}` }, signal });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(res.status, data.error ?? 'UnknownError', data.message ?? `HTTP ${res.status}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }, FETCH_TIMEOUT_MS);
}

function prune(keep: string) {
  try {
    const entries = cacheDir()
      .list()
      .filter((f): f is File => f instanceof File)
      .map((f) => ({ file: f, name: f.name, size: f.size ?? 0, modified: f.modificationTime ?? 0 }));
    const drop = new Set(toPrune(entries, BLOB_CACHE_CAP, keep));
    for (const e of entries) if (drop.has(e.name)) e.file.delete();
  } catch {
    // A cache that can't be pruned now will be next time.
  }
}

/** The bytes of a message's image: from disk if cached, else fetched and cached. */
export async function messageImage(session: AppSession, message: string, cid: string): Promise<Uint8Array> {
  if (!isCid(cid)) throw new Error('not a CID');
  const file = new File(cacheDir(), cid);
  if (file.exists) {
    try {
      const bytes = await file.bytes();
      if (__DEV__) console.log(`[blobs] ${cid.slice(-6)} from disk`);
      return bytes;
    } catch {
      // Unreadable: fetch it again.
    }
  }
  let pending = fetching.get(cid);
  if (!pending) {
    pending = download(session, message, cid)
      .then(async (bytes) => {
        if (__DEV__) console.log(`[blobs] ${cid.slice(-6)} from the network`);
        try {
          await file.write(bytes);
          prune(cid);
        } catch {
          // Shown anyway; cached next time.
        }
        return bytes;
      })
      .finally(() => fetching.delete(cid));
    fetching.set(cid, pending);
  }
  return pending;
}

/** messageImage as a data: URL, for blobs.get. */
export async function messageImageDataUrl(session: AppSession, message: string, cid: string, mimeType: string): Promise<string> {
  return dataUrl(mimeType, await messageImage(session, message, cid));
}

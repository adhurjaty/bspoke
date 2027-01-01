import { File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as MediaLibrary from 'expo-media-library';
import * as Sharing from 'expo-sharing';

import { ApiError, timed } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import {
  centredSquare,
  fitWithin,
  ICON_SIDE,
  MAX_IMAGE_BYTES,
  megabytes,
  PHOTO_QUALITY,
  PHOTO_QUALITY_SMALLER,
  sniff,
} from '@/lib/image-format';

/** An image ready to send: a local file within the limits, and its size in pixels. */
export type Attachment = {
  uri: string;
  mimeType: string;
  size: number;
  width: number;
  height: number;
  /** A small JPEG of it as a data: URL, for web viewers to draw while it sends (M11 T4). */
  thumbnail?: string;
};

/** A blob as uploadBlob returns it (JSON: the CID is {$link}). */
export type BlobJson = { $type: 'blob'; ref: { $link: string }; mimeType: string; size: number };

/** Why an image can't be sent, worded for the person sending it. */
export class ImageError extends Error {}

/** The long side of a pending photo's thumbnail. */
const THUMBNAIL_EDGE = 320;
const THUMBNAIL_QUALITY = 0.6;

/** A thumbnail (the first frame, for a GIF), or nothing if it can't be made. */
async function thumbnail(uri: string, width: number, height: number): Promise<string | undefined> {
  try {
    const size = fitWithin(width, height, THUMBNAIL_EDGE);
    const context = ImageManipulator.manipulate(uri);
    if (size) context.resize(size);
    const saved = await (await context.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: THUMBNAIL_QUALITY, base64: true });
    return saved.base64 ? `data:image/jpeg;base64,${saved.base64}` : undefined;
  } catch {
    return undefined; // viewers draw a placeholder
  }
}

// Uploads can be large on a slow connection.
const UPLOAD_TIMEOUT_MS = 60_000;

/**
 * Makes a picked or pasted image sendable (M6-D3): a GIF or animated WebP
 * as it is, if it's within 2 MB; anything else as a JPEG at most 2048 px on
 * the long side, which also drops its location and other metadata.
 */
export async function prepare(uri: string): Promise<Attachment> {
  const file = new File(uri);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes.subarray(0, 32));
  if (!kind) throw new ImageError('That isn’t a photo or GIF bspoke can send.');
  if (kind.animated) {
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new ImageError(`That GIF is too big to send (${megabytes(bytes.length)}; the limit is ${megabytes(MAX_IMAGE_BYTES)}).`);
    }
    const ref = await Image.loadAsync(uri);
    return { uri, mimeType: kind.mimeType, size: bytes.length, width: ref.width, height: ref.height, thumbnail: await thumbnail(uri, ref.width, ref.height) };
  }
  const original = await ImageManipulator.manipulate(uri).renderAsync();
  const target = fitWithin(original.width, original.height);
  const image = target ? await ImageManipulator.manipulate(original).resize(target).renderAsync() : original;
  for (const compress of [PHOTO_QUALITY, PHOTO_QUALITY_SMALLER]) {
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress });
    const size = new File(saved.uri).size ?? 0;
    if (size > 0 && size <= MAX_IMAGE_BYTES) {
      return { uri: saved.uri, mimeType: 'image/jpeg', size, width: saved.width, height: saved.height, thumbnail: await thumbnail(saved.uri, saved.width, saved.height) };
    }
  }
  throw new ImageError('That photo is too big to send.');
}

/**
 * Makes a picked image a group icon (M8-D6): its centred square, 512 px, as
 * a JPEG (well under the 1 MB limit, and without location data).
 */
export async function prepareIcon(uri: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; mimeType: string }> {
  const original = await ImageManipulator.manipulate(uri).renderAsync();
  const square = centredSquare(original.width, original.height);
  const image = await ImageManipulator.manipulate(uri)
    .crop(square)
    .resize({ width: ICON_SIDE, height: ICON_SIDE })
    .renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: PHOTO_QUALITY });
  return { bytes: new Uint8Array(await new File(saved.uri).arrayBuffer()), mimeType: 'image/jpeg' };
}

/**
 * Uploads an image to the sender's PDS. It's stored by its content, so
 * uploading the same file again gives the same blob; the PDS keeps it only
 * once a message uses it.
 */
export async function uploadBlob(session: AppSession, image: Attachment): Promise<BlobJson> {
  const body = new Uint8Array(await new File(image.uri).arrayBuffer());
  return timed(async (signal) => {
    const res = await session.fetchHandler('/xrpc/com.atproto.repo.uploadBlob', {
      method: 'POST',
      headers: { 'content-type': image.mimeType },
      body,
      signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? 'UnknownError', data.message ?? `HTTP ${res.status}`);
    return data.blob as BlobJson;
  }, UPLOAD_TIMEOUT_MS);
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
};

/**
 * A file of an image expo-image has already loaded (by its cacheKey, the
 * CID), named with its type's extension so Photos and share targets
 * recognise it; null if it isn't cached yet.
 */
async function cachedFile(cacheKey: string, mimeType: string): Promise<File | null> {
  const path = await Image.getCachePathAsync(cacheKey);
  if (!path) return null;
  const source = new File(path.startsWith('file://') ? path : `file://${path}`);
  if (!source.exists) return null;
  const copy = new File(Paths.cache, `bspoke-${cacheKey.slice(-8)}.${EXTENSIONS[mimeType] ?? 'jpg'}`);
  await source.copy(copy, { overwrite: true });
  return copy;
}

/**
 * Saves a loaded image to the phone's photos, asking for permission (to
 * add photos only) the first time. Resolves to what happened.
 */
export async function saveToPhotos(cacheKey: string, mimeType: string): Promise<'saved' | 'denied' | 'notLoaded'> {
  const file = await cachedFile(cacheKey, mimeType);
  if (!file) return 'notLoaded';
  const permission = await MediaLibrary.requestPermissionsAsync(true, ['photo']);
  if (!permission.granted) return 'denied';
  await MediaLibrary.Asset.create(file.uri);
  return 'saved';
}

/** Opens the share sheet for a loaded image; false if it isn't loaded yet. */
export async function shareImage(cacheKey: string, mimeType: string): Promise<boolean> {
  const file = await cachedFile(cacheKey, mimeType);
  if (!file) return false;
  await Sharing.shareAsync(file.uri, { mimeType });
  return true;
}

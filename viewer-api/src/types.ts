// Data shapes passed between the host (the bspoke app) and a viewer (a web
// page drawing a channel). Everything is plain JSON: no Dates, no classes.

/** An `at://` or `at:space/...` record URI. */
export type RecordUri = string;
/** A DID, such as `did:plc:...`. */
export type Did = string;
/** A CID, as a base32 string. */
export type Cid = string;
/** An NSID, such as `social.bspoke.chat.message`. */
export type Nsid = string;
/** An RFC 3339 timestamp. */
export type Datetime = string;

/** A record and the version of it, as atproto's `com.atproto.repo.strongRef`. */
export interface StrongRef {
  uri: RecordUri;
  cid: Cid;
}

/** A blob the host can fetch for the viewer with `blobs.get`. */
export interface BlobView {
  /** The record that holds the blob. */
  uri: RecordUri;
  cid: Cid;
  mimeType: string;
}

/** Who wrote a record, as the host knows them. */
export interface AuthorView {
  did: Did;
  handle: string;
  /** The member's alias in this group, if they set one. Show this before the handle. */
  displayName?: string;
  avatar?: BlobView;
  /** False once they've left the group; their records stay. */
  isMember: boolean;
}

export interface MemberView extends AuthorView {
  joinedAt: Datetime;
  isOwner: boolean;
}

export interface TopicView {
  slug: string;
  name: string;
  pinned: boolean;
}

export interface GroupView {
  /** The group's space. */
  space: string;
  name: string;
  description?: string;
  icon?: BlobView;
  memberCount: number;
  topics: TopicView[];
}

/** One emoji's reactions to a record. Any record can be reacted to. */
export interface ReactionSummary {
  emoji: string;
  count: number;
  reactors: Did[];
  /** The user reacted with this emoji (including a reaction still being sent). */
  mine: boolean;
}

/**
 * A record as the host serves it. `value` is the record exactly as its author
 * wrote it; the viewer knows its lexicon (or shows a fallback).
 */
export interface RecordView<V = unknown> {
  uri: RecordUri;
  cid: Cid;
  collection: Nsid;
  rkey: string;
  author: AuthorView;
  value: V;
  /**
   * When the author's PDS accepted the record, from its key. Trust this, not
   * any `createdAt` in `value` (the author's app sets that). Order by it and
   * apply deadlines by it.
   */
  indexedAt: Datetime;
  /** When the record was last updated, if it was. */
  editedAt?: Datetime;
  /** Absent when there are none. */
  reactions?: ReactionSummary[];
}

/** What the group lets this viewer do (from its `group.appInstall` record). */
export interface Grant {
  /** NSIDs or globs such as `com.example.poll.*`. Never includes `social.bspoke.chat.message` for writing. */
  collections: string[];
  actions: ('read' | 'create' | 'update' | 'delete')[];
}

/** Where and why the viewer was opened. */
export interface LaunchContext {
  space: string;
  /** The channel's topic slug. Absent when the viewer shows the whole group. */
  topic?: string;
  /** A record the viewer should scroll to (from `viewers.open`). */
  focus?: RecordUri;
}

export interface ThemeColors {
  text: string;
  textSecondary: string;
  background: string;
  backgroundElement: string;
  backgroundSelected: string;
  accent: string;
  accentSoft: string;
  accentBorder: string;
  danger: string;
}

export interface Theme {
  scheme: 'light' | 'dark';
  colors: ThemeColors;
  /** The system text size, as a multiple of the default (1 = default). */
  fontScale: number;
}

/** Heights in CSS pixels at the bottom of the viewer's area. */
export interface Layout {
  /** The host's composer, 0 when hidden. The viewer's area already ends above it. */
  composerHeight: number;
  /** The keyboard, 0 when down. The viewer's area already ends above it. */
  keyboardHeight: number;
}

export interface ReadState {
  /** The newest record the user has seen in this channel. Absent if never read. */
  lastRead?: RecordUri;
  lastReadAt?: Datetime;
}

/** A local image in a send that hasn't finished, small enough to draw at once. */
export interface PendingImage {
  /** A `data:` URL of a thumbnail (about 320 px), not the full image. Empty if the host couldn't make one: draw a box of the image's shape. */
  thumbnail: string;
  width: number;
  height: number;
  mimeType: string;
}

export type SendState = 'queued' | 'uploading' | 'sending' | 'sent' | 'failed';

/**
 * A write that hasn't finished: the user's own messages from the composer, and
 * records the viewer created, updated or deleted. Draw pending ones however you
 * like; when the record arrives in a `record` event, drop the pending one with
 * the same `uri`.
 */
export interface PendingSend {
  id: string;
  op: 'create' | 'update' | 'delete';
  /** Known before the send finishes (the host chooses record keys). */
  uri: RecordUri;
  collection: Nsid;
  state: SendState;
  /** The record as it will be written. For messages, images are in `images` instead until uploaded. */
  value?: unknown;
  images?: PendingImage[];
  /** Why it failed, when `state` is `failed`. */
  error?: string;
  createdAt: Datetime;
}

export interface ComposerMenuItem {
  /** Yours to choose; comes back in the `composer.menu` event. */
  id: string;
  /** Up to 24 characters. */
  label: string;
}

/** `social.bspoke.chat.message`, the record the host's composer writes. */
export interface ChatMessage {
  $type?: 'social.bspoke.chat.message';
  text: string;
  facets?: unknown[];
  topic?: string;
  reply?: { root: StrongRef; parent: StrongRef };
  embeds?: (ChatImageEmbed | ChatRecordEmbed)[];
  createdAt: Datetime;
}

export interface ChatImageEmbed {
  $type: 'social.bspoke.chat.message#imageEmbed';
  image: { $type: 'blob'; ref: { $link: Cid }; mimeType: string; size: number };
  alt?: string;
  aspectRatio?: { width: number; height: number };
}

export interface ChatRecordEmbed {
  $type: 'social.bspoke.chat.message#recordEmbed';
  record: StrongRef;
}

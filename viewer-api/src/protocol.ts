// The wire protocol between a viewer and the host. Viewers normally use the
// client in client.ts (`bspoke.js`), which hides all of this.

import type {
  BlobView,
  ComposerMenuItem,
  Datetime,
  Did,
  Grant,
  GroupView,
  LaunchContext,
  Layout,
  MemberView,
  Nsid,
  PendingSend,
  ReactionSummary,
  ReadState,
  RecordUri,
  RecordView,
  StrongRef,
  Theme,
} from './types.ts';

export const API_VERSION = 0;

/** Everything the viewer needs to draw its first frame. */
export interface Init {
  apiVersion: typeof API_VERSION;
  context: LaunchContext;
  me: { did: Did };
  group: GroupView;
  grant: Grant;
  theme: Theme;
  reduceMotion: boolean;
  layout: Layout;
  read: ReadState;
  /** Sends that hadn't finished when the viewer opened. */
  pending: PendingSend[];
  /** False while the host can't reach the backend; writes queue meanwhile. */
  online: boolean;
}

export interface ListRecordsParams {
  /** One or more NSIDs, each within the grant. */
  collection: Nsid | Nsid[];
  /** Records whose top-level `topic` is this. Defaults to the launch topic; `null` for every topic. */
  topic?: string | null;
  /** Records whose `subject.uri` is one of these (up to 25). */
  subject?: RecordUri | RecordUri[];
  author?: Did;
  /** 1 to 100, default 50. */
  limit?: number;
  /** From the previous page; returns older records. */
  cursor?: string;
}

/** Every request: its params and what it resolves with. */
export interface Methods {
  /** Call once, first. Resolves with the starting state; events start after it. */
  'viewer.ready': { params: Record<string, never>; result: Init };
  /** Shown in the host's dev log. Ignored in release builds. */
  'viewer.log': { params: { level: 'info' | 'warn' | 'error'; message: string }; result: void };

  /** Newest first (by `indexedAt`). */
  'records.list': { params: ListRecordsParams; result: { records: RecordView[]; cursor?: string } };
  'records.get': { params: { uri: RecordUri }; result: RecordView };
  /**
   * Queue a new record in the user's repo in this space. Resolves once it's
   * checked against its lexicon and queued, with its URI and CID (the host
   * chooses the key and computes the CID, so both are final before the write
   * reaches the PDS); follow its progress in `send` events.
   */
  'records.create': { params: { collection: Nsid; value: unknown }; result: { uri: RecordUri; cid: string; sendId: string } };
  /** The user's own records only. */
  'records.update': { params: { uri: RecordUri; value: unknown }; result: { cid: string; sendId: string } };
  /** The user's own records only. */
  'records.delete': { params: { uri: RecordUri }; result: { sendId: string } };

  'members.list': { params: { cursor?: string }; result: { members: MemberView[]; cursor?: string } };
  'group.get': { params: Record<string, never>; result: GroupView };

  /** The blob's bytes as a `data:` URL. The host caches by CID. */
  'blobs.get': { params: { uri: RecordUri; cid: string }; result: { dataUrl: string; mimeType: string } };

  'reactions.add': { params: { subject: StrongRef; emoji: string }; result: void };
  'reactions.remove': { params: { subject: RecordUri; emoji: string }; result: void };

  /** Retry a failed send. */
  'sends.retry': { params: { id: string }; result: void };
  /** Give up on a failed or queued send. */
  'sends.discard': { params: { id: string }; result: void };

  'composer.focus': { params: Record<string, never>; result: void };
  /** Replace the draft's text. Asks nothing; the user still presses Send. */
  'composer.setDraft': { params: { text: string }; result: void };
  /** Put a card for a record in the draft, with suggested text. The user sends it as a chat message embedding the record. */
  'composer.attachRecord': { params: { record: StrongRef; text?: string }; result: void };
  'composer.setVisible': { params: { visible: boolean }; result: void };
  /** Add or replace an entry in the composer's ＋ menu (up to 3 per viewer). */
  'composer.addMenuItem': { params: ComposerMenuItem; result: void };
  'composer.removeMenuItem': { params: { id: string }; result: void };

  /** Full screen, in the host's viewer (swipe, pinch, save, share). */
  'images.open': { params: { images: BlobView[]; index: number }; result: void };
  /** The host's sheet for a record: reactions, Copy, edit, delete, report, block, takedown. */
  'menu.open': { params: { uri: RecordUri }; result: void };
  'read.mark': { params: { uri: RecordUri }; result: void };
  /** The host asks the user before leaving the app. Resolves `false` if they cancel. */
  'links.open': { params: { url: string }; result: { opened: boolean } };
  /** Open a record in the group's suggested viewer for its collection. Rejects with `NoViewer` if none is installed. */
  'viewers.open': { params: { uri: RecordUri }; result: void };
}

export type Method = keyof Methods;
export type Params<M extends Method> = Methods[M]['params'];
export type Result<M extends Method> = Methods[M]['result'];

/** Everything the host pushes, after `viewer.ready` resolves. */
export interface Events {
  /** A record in a granted collection was created, updated or deleted (live). */
  record:
    | { op: 'create' | 'update'; record: RecordView }
    | { op: 'delete'; uri: RecordUri; collection: Nsid };
  /** A record's reactions changed. `reactions` is the full new list. */
  reactions: { subject: RecordUri; reactions: ReactionSummary[] };
  /** A pending send changed state. When `state` is `sent`, the record follows in a `record` event. */
  send: PendingSend;
  /** A pending send went away (sent and its record arrived, or discarded). */
  'send.removed': { id: string };
  theme: Theme;
  reduceMotion: { reduceMotion: boolean };
  layout: Layout;
  online: { online: boolean };
  group: GroupView;
  /** Someone joined, left, or changed their alias. Re-fetch with `members.list` if you keep a list. */
  members: { changed: Did[] };
  read: ReadState;
  /** The user tapped one of the viewer's ＋ menu entries. */
  'composer.menu': { id: string };
  /** `viewers.open` targeted this viewer while it was already open. */
  focus: { uri: RecordUri };
}

export type EventName = keyof Events;

export interface ApiError {
  error: ErrorName;
  message?: string;
}

export type ErrorName =
  /** Malformed params. */
  | 'InvalidRequest'
  /** The collection or action isn't in the grant. */
  | 'NotGranted'
  /** The record doesn't match its lexicon (or the lexicon couldn't be resolved). */
  | 'InvalidRecord'
  | 'NotFound'
  /** Updating or deleting someone else's record. */
  | 'NotOwner'
  /** `viewers.open` on a collection with no viewer installed. */
  | 'NoViewer'
  | 'RateLimited'
  /** The method exists but this host can't do it (an older app). */
  | 'Unsupported'
  | 'InternalError';

// Envelopes. Viewer to host: a JSON string through
// `window.ReactNativeWebView.postMessage`. Host to viewer: the host calls
// `window.__bspoke.receive(envelope)` with a parsed object.

export interface RequestEnvelope<M extends Method = Method> {
  bspoke: typeof API_VERSION;
  kind: 'request';
  id: number;
  method: M;
  params: Params<M>;
}

export type ResponseEnvelope =
  | { bspoke: typeof API_VERSION; kind: 'response'; id: number; ok: true; result: unknown }
  | { bspoke: typeof API_VERSION; kind: 'response'; id: number; ok: false; error: ApiError };

export interface EventEnvelope<E extends EventName = EventName> {
  bspoke: typeof API_VERSION;
  kind: 'event';
  event: E;
  data: Events[E];
  at: Datetime;
}

/**
 * The host's heartbeat, about once a second. The client answers with a pong
 * itself; a viewer whose page stops answering (a busy loop, a crash) is
 * replaced by the default. Viewers never see these.
 */
export interface PingEnvelope {
  bspoke: typeof API_VERSION;
  kind: 'ping';
  n: number;
}

export interface PongEnvelope {
  bspoke: typeof API_VERSION;
  kind: 'pong';
  n: number;
}

export type HostEnvelope = ResponseEnvelope | EventEnvelope | PingEnvelope;
export type ViewerEnvelope = RequestEnvelope | PongEnvelope;

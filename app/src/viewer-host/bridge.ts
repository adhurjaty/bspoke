// The host side of viewer API v0 (M11 T2): answers a viewer's requests from
// the chat's state and turns changes in that state into events. Pure: the
// screen supplies everything through BridgeDeps (see use-viewer-bridge.ts),
// so this file runs under node's tests.
//
// M11 serves the chat lexicon only (docs/M11.md, Scope): the grant is
// social.bspoke.chat.message, read-only. Writes are NotGranted; methods for
// later milestones are Unsupported.

import type {
  BlobView,
  ChatMessage,
  Events,
  Grant,
  GroupView,
  Init,
  Layout,
  MemberView,
  Method,
  PendingSend,
  ReactionSummary,
  RecordView,
  SendState,
  Theme,
} from '@bspoke/viewer-api';

import type { Group, Member, MessageView } from '@/lib/api';
import type { Outgoing } from '@/lib/use-chat';

import { ViewerApiError } from './errors.ts';

export const MESSAGE = 'social.bspoke.chat.message';

export const CHAT_GRANT: Grant = { collections: [MESSAGE], actions: ['read'] };

/** Everything the bridge needs from the screen. Getters read the latest state. */
export type BridgeDeps = {
  me: string;
  space: string;
  topic: string;
  /** A message to open at (a push for it, say): the launch context's focus. */
  focus?: string;
  /** The chat's messages as shown (with edits, deletes and reactions not yet confirmed). */
  messages: () => MessageView[] | null;
  outgoing: () => Outgoing[];
  online: () => boolean;
  theme: () => Theme;
  reduceMotion: () => boolean;
  layout: () => Layout;
  group: () => Promise<Group>;
  members: () => Promise<Member[]>;
  /** chat.getMessages. */
  fetchMessages: (p: { topic?: string; cursor?: string; limit?: number }) => Promise<{ messages: MessageView[]; cursor?: string }>;
  /** use-chat's toggle; returns an error to show, or null. */
  react: (m: MessageView, emoji: string) => string | null;
  retry: (id: string) => void;
  /** Gives up on a failed or queued send; false if it can't be given up. */
  discard: (id: string) => boolean;
  composer: { focus: () => void; setDraft: (text: string) => void; setVisible: (visible: boolean) => void };
  openImages: (m: MessageView, images: BlobView[], index: number) => void;
  /** One of m's images as a data: URL (cached on disk by CID). */
  blob: (m: MessageView, cid: string, mimeType: string) => Promise<string>;
  openMenu: (m: MessageView) => void;
  /** Asks before leaving the app; resolves false if the user cancels. */
  openLink: (url: string) => Promise<boolean>;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  /** Called on viewer.ready, so events start from the state the viewer was given. */
  onReady: () => void;
};

// --- Mapping ----------------------------------------------------------------

/** The collection and record key, from either URI form (at:// or at:space/...). */
export function parseUri(uri: string): { collection: string; rkey: string } | null {
  const parts = uri.split('/');
  if (parts.length < 3) return null;
  const rkey = parts[parts.length - 1];
  const collection = parts[parts.length - 2];
  if (!rkey || !/^[a-zA-Z][a-zA-Z0-9-]*(\.[a-zA-Z0-9-]+){2,}$/.test(collection)) return null;
  return { collection, rkey };
}

/** atproto's placeholder for a handle that doesn't verify. */
const INVALID_HANDLE = 'handle.invalid';

/**
 * The record as its author wrote it: the backend's `record` (M11-D2). A
 * message it hasn't backfilled yet is rebuilt from the indexed fields, which
 * drops facets and replies (bspoke doesn't write either yet) and the images'
 * sizes (0).
 */
export function recordValue(m: MessageView): ChatMessage {
  const written = m.record;
  if (written?.$type === MESSAGE && typeof written.text === 'string') return written as unknown as ChatMessage;
  const value: ChatMessage = { $type: MESSAGE, text: m.text, topic: m.topic, createdAt: m.createdAt };
  if (m.images?.length) {
    value.embeds = m.images.map((i) => ({
      $type: 'social.bspoke.chat.message#imageEmbed' as const,
      image: { $type: 'blob' as const, ref: { $link: i.cid }, mimeType: i.mimeType, size: 0 },
      ...(i.alt ? { alt: i.alt } : {}),
      ...(i.aspectRatio ? { aspectRatio: { width: i.aspectRatio.width, height: i.aspectRatio.height } } : {}),
    }));
  }
  return value;
}

export function toReactions(m: MessageView, me: string): ReactionSummary[] | undefined {
  if (!m.reactions?.length) return undefined;
  return m.reactions.map((r) => {
    const reactors: string[] = [...new Set<string>(r.reactors.map((x) => x.did))];
    return { emoji: r.emoji, count: r.count, reactors, mine: reactors.includes(me) };
  });
}

export function toRecordView(m: MessageView, me: string): RecordView<ChatMessage> {
  const parsed = parseUri(m.uri);
  const view: RecordView<ChatMessage> = {
    uri: m.uri,
    cid: m.cid ?? '',
    collection: parsed?.collection ?? MESSAGE,
    rkey: parsed?.rkey ?? '',
    author: {
      did: m.author.did,
      handle: m.author.handle ?? INVALID_HANDLE,
      ...(m.author.displayName ? { displayName: m.author.displayName } : {}),
      isMember: m.author.isMember,
    },
    value: recordValue(m),
    indexedAt: m.sentAt,
  };
  if (m.editedAt) view.editedAt = m.editedAt;
  const reactions = toReactions(m, me);
  if (reactions) view.reactions = reactions;
  return view;
}

const SEND_STATE: Record<Outgoing['state'], SendState> = {
  sending: 'sending',
  queued: 'queued',
  sent: 'sent',
  delayed: 'sent', // sent, waiting longer than usual for the backend
  failed: 'failed',
};

/** One of the composer's messages that hasn't arrived, with its photos' thumbnails. */
export function toPendingSend(o: Outgoing, topic: string): PendingSend {
  const uploading = o.state === 'sending' && o.images.length > 0 && !o.blobs;
  const p: PendingSend = {
    id: o.id,
    op: 'create',
    uri: o.uri,
    collection: MESSAGE,
    state: uploading ? 'uploading' : SEND_STATE[o.state],
    value: { $type: MESSAGE, text: o.text, topic, createdAt: o.createdAt } satisfies ChatMessage,
    createdAt: o.createdAt,
  };
  if (o.images.length) {
    p.images = o.images.map((i) => ({ thumbnail: i.thumbnail ?? '', width: i.width, height: i.height, mimeType: i.mimeType }));
  }
  if (o.state === 'failed' && o.error) p.error = o.error;
  return p;
}

export function toGroupView(g: Group): GroupView {
  return {
    space: g.space,
    name: g.name,
    ...(g.description ? { description: g.description } : {}),
    // The icon needs blobs.get (T4); viewers draw initials meanwhile.
    memberCount: g.memberCount ?? 0,
    topics: (g.topics ?? []).map((t) => ({ slug: t.slug, name: t.name, pinned: t.pinned })),
  };
}

export function toMemberView(m: Member): MemberView {
  return {
    did: m.did,
    handle: m.handle ?? INVALID_HANDLE,
    ...(m.displayName ? { displayName: m.displayName } : {}),
    isMember: true,
    joinedAt: m.joinedAt,
    isOwner: !!m.isOwner,
  };
}

// --- Events -----------------------------------------------------------------

export type BridgeEvent = { [E in keyof Events]: { event: E; data: Events[E] } }[keyof Events];

const contentKey = (m: MessageView) => JSON.stringify([m.cid ?? '', m.editedAt ?? '', m.text, m.images ?? []]);
const reactionsKey = (m: MessageView) => JSON.stringify(m.reactions ?? []);

/**
 * The record and reactions events between two states of the chat. A message
 * that's new is a create, a changed one an update (with its reactions), one
 * whose reactions alone changed a reactions event, and one that's gone a
 * delete (use-chat drops only deleted messages).
 */
export function recordEvents(prev: MessageView[], next: MessageView[], me: string): BridgeEvent[] {
  const before = new Map(prev.map((m) => [m.uri, m]));
  const out: BridgeEvent[] = [];
  // Oldest first, so a viewer inserting in arrival order gets them in order.
  for (const m of [...next].reverse()) {
    const old = before.get(m.uri);
    before.delete(m.uri);
    if (!old) out.push({ event: 'record', data: { op: 'create', record: toRecordView(m, me) } });
    else if (contentKey(old) !== contentKey(m)) out.push({ event: 'record', data: { op: 'update', record: toRecordView(m, me) } });
    else if (reactionsKey(old) !== reactionsKey(m)) out.push({ event: 'reactions', data: { subject: m.uri, reactions: toReactions(m, me) ?? [] } });
  }
  for (const uri of before.keys()) out.push({ event: 'record', data: { op: 'delete', uri, collection: MESSAGE } });
  return out;
}

/** send and send.removed events between two lists of pending sends. */
export function sendEvents(prev: PendingSend[], next: PendingSend[]): BridgeEvent[] {
  const before = new Map(prev.map((p) => [p.id, JSON.stringify(p)]));
  const out: BridgeEvent[] = [];
  for (const p of next) {
    if (before.get(p.id) !== JSON.stringify(p)) out.push({ event: 'send', data: p });
    before.delete(p.id);
  }
  for (const id of before.keys()) out.push({ event: 'send.removed', data: { id } });
  return out;
}

// --- Requests ---------------------------------------------------------------

const invalid = (message: string) => new ViewerApiError('InvalidRequest', message);

type Obj = Record<string, unknown>;

function obj(params: unknown): Obj {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw invalid('params must be an object');
  return params as Obj;
}

function str(p: Obj, key: string, opts: { optional?: false; max?: number }): string;
function str(p: Obj, key: string, opts: { optional: true; max?: number }): string | undefined;
function str(p: Obj, key: string, { optional = false, max = 8192 }: { optional?: boolean; max?: number }): string | undefined {
  const v = p[key];
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string' || v === '' || v.length > max) throw invalid(`${key} must be a string of 1 to ${max} characters`);
  return v;
}

function bool(p: Obj, key: string): boolean {
  if (typeof p[key] !== 'boolean') throw invalid(`${key} must be true or false`);
  return p[key] as boolean;
}

/** A record URI in a granted collection. */
function grantedUri(uri: string): string {
  const parsed = parseUri(uri);
  if (!parsed) throw invalid('not a record URI');
  if (parsed.collection !== MESSAGE) throw new ViewerApiError('NotGranted', `${parsed.collection} isn't in this viewer's grant`);
  return uri;
}

const NOT_GRANTED_WRITE = new ViewerApiError(
  'NotGranted',
  'This viewer can read chat messages only; they are written by the host’s composer.',
);

/** The method exists in v0, but not in this release (docs/M11.md, Scope). */
const LATER = new Set<string>([
  'read.mark',
  'composer.attachRecord',
  'composer.addMenuItem',
  'composer.removeMenuItem',
  'viewers.open',
]);

export type Bridge = {
  handle: (method: Method | string, params: unknown) => Promise<unknown>;
  /** The state viewer.ready resolves with. */
  init: () => Promise<Init>;
  /**
   * Forgets the records served from older pages that match (a blocked
   * author's, a taken-down one) and returns their URIs, for delete events:
   * changes to the chat's newest page arrive as events anyway, older pages'
   * don't.
   */
  forget: (match: (m: MessageView) => boolean) => string[];
};

export function createBridge(deps: BridgeDeps): Bridge {
  // Records served from older pages, so records.get, menus and reactions can
  // find them after use-chat's newest page has moved on.
  const served = new Map<string, MessageView>();

  const find = (uri: string): MessageView | undefined => deps.messages()?.find((m) => m.uri === uri) ?? served.get(uri);
  const mustFind = (uri: string): MessageView => {
    const m = find(grantedUri(uri));
    if (!m) throw new ViewerApiError('NotFound', 'No such record in this channel');
    return m;
  };

  const init = async (): Promise<Init> => ({
    apiVersion: 0,
    context: { space: deps.space, topic: deps.topic, ...(deps.focus ? { focus: deps.focus } : {}) },
    me: { did: deps.me },
    group: toGroupView(await deps.group()),
    grant: CHAT_GRANT,
    theme: deps.theme(),
    reduceMotion: deps.reduceMotion(),
    layout: deps.layout(),
    read: {},
    pending: deps.outgoing().map((o) => toPendingSend(o, deps.topic)),
    online: deps.online(),
  });

  const handlers: Record<string, (p: Obj) => unknown> = {
    'viewer.ready': async () => {
      const state = await init();
      deps.onReady();
      return state;
    },
    'viewer.log': (p) => {
      const level = p.level;
      if (level !== 'info' && level !== 'warn' && level !== 'error') throw invalid('level must be info, warn or error');
      deps.log(level, str(p, 'message', { max: 2000 }));
    },

    'records.list': async (p) => {
      const collections = Array.isArray(p.collection) ? p.collection : [p.collection];
      if (!collections.length || collections.some((c) => typeof c !== 'string' || !c)) throw invalid('collection must be an NSID or a list of them');
      const outside = collections.find((c) => c !== MESSAGE);
      if (outside) throw new ViewerApiError('NotGranted', `${outside} isn't in this viewer's grant`);
      let topic: string | undefined = deps.topic;
      if (p.topic === null) topic = undefined;
      else if (p.topic !== undefined) topic = str(p, 'topic', { max: 64 });
      if (p.subject !== undefined) {
        const subjects = Array.isArray(p.subject) ? p.subject : [p.subject];
        if (!subjects.length || subjects.length > 25 || subjects.some((s) => typeof s !== 'string')) throw invalid('subject must be a URI or up to 25 of them');
        return { records: [] }; // chat messages have no subject
      }
      const author = str(p, 'author', { optional: true, max: 2048 });
      let limit: number | undefined;
      if (p.limit !== undefined) {
        if (typeof p.limit !== 'number' || !Number.isInteger(p.limit) || p.limit < 1 || p.limit > 100) throw invalid('limit must be a whole number from 1 to 100');
        limit = p.limit;
      }
      const cursor = str(p, 'cursor', { optional: true });
      let page: { messages: MessageView[]; cursor?: string };
      try {
        page = await deps.fetchMessages({ topic, cursor, limit });
      } catch {
        // No connection: a viewer reloading (after a crash, say) still gets
        // the messages the chat has, as one page.
        const have = deps.messages();
        if (cursor || topic !== deps.topic || !have?.length) throw new ViewerApiError('InternalError', deps.online() ? 'Couldn’t load messages' : 'Couldn’t load messages: no connection');
        page = { messages: have.slice(0, limit ?? 50) };
      }
      // What the chat shows wins: edits, deletes and reactions not yet confirmed.
      const shown = new Map((deps.messages() ?? []).map((m) => [m.uri, m]));
      const records = [];
      for (const fetched of page.messages) {
        const m = shown.get(fetched.uri) ?? fetched;
        served.set(m.uri, m);
        if (author && m.author.did !== author) continue;
        records.push(toRecordView(m, deps.me));
      }
      return page.cursor ? { records, cursor: page.cursor } : { records };
    },
    'records.get': (p) => toRecordView(mustFind(str(p, 'uri', { max: 8192 })), deps.me),
    'records.create': () => {
      throw NOT_GRANTED_WRITE;
    },
    'records.update': () => {
      throw NOT_GRANTED_WRITE;
    },
    'records.delete': () => {
      throw NOT_GRANTED_WRITE;
    },

    'members.list': async () => ({ members: (await deps.members()).map(toMemberView) }),
    'group.get': async () => toGroupView(await deps.group()),

    'blobs.get': async (p) => {
      const m = mustFind(str(p, 'uri', {}));
      const cid = str(p, 'cid', { max: 256 });
      const image = m.images?.find((i) => i.cid === cid);
      if (!image) throw new ViewerApiError('NotFound', 'No such blob in this record');
      try {
        return { dataUrl: await deps.blob(m, cid, image.mimeType), mimeType: image.mimeType };
      } catch (e) {
        throw new ViewerApiError(
          (e as { status?: number }).status === 404 ? 'NotFound' : 'InternalError',
          deps.online() ? 'Couldn’t load the image' : 'Couldn’t load the image: no connection',
        );
      }
    },

    'reactions.add': (p) => {
      const subject = obj(p.subject);
      const m = mustFind(str(subject, 'uri', {}));
      str(subject, 'cid', { max: 256 });
      const emoji = str(p, 'emoji', { max: 64 });
      if (toReactions(m, deps.me)?.some((r) => r.emoji === emoji && r.mine)) return; // already
      const err = deps.react(m, emoji);
      if (err) throw invalid(err);
    },
    'reactions.remove': (p) => {
      const m = mustFind(str(p, 'subject', {}));
      const emoji = str(p, 'emoji', { max: 64 });
      if (!toReactions(m, deps.me)?.some((r) => r.emoji === emoji && r.mine)) return; // not there
      const err = deps.react(m, emoji);
      if (err) throw invalid(err);
    },

    'sends.retry': (p) => {
      const id = str(p, 'id', { max: 256 });
      const o = deps.outgoing().find((x) => x.id === id);
      if (!o) throw new ViewerApiError('NotFound', 'No such send');
      if (o.state !== 'failed' && o.state !== 'queued') throw invalid('Only a failed or queued send can be retried');
      deps.retry(id);
    },
    'sends.discard': (p) => {
      const id = str(p, 'id', { max: 256 });
      if (!deps.outgoing().some((x) => x.id === id)) throw new ViewerApiError('NotFound', 'No such send');
      if (!deps.discard(id)) throw invalid('Only a failed or queued send can be discarded');
    },

    'composer.focus': () => deps.composer.focus(),
    'composer.setDraft': (p) => {
      if (typeof p.text !== 'string' || p.text.length > 20000) throw invalid('text must be a string of up to 20000 characters');
      deps.composer.setDraft(p.text);
    },
    'composer.setVisible': (p) => deps.composer.setVisible(bool(p, 'visible')),

    'images.open': (p) => {
      if (!Array.isArray(p.images) || !p.images.length || p.images.length > 10) throw invalid('images must list 1 to 10 images');
      const images: BlobView[] = p.images.map((i) => {
        const b = obj(i);
        return { uri: str(b, 'uri', {}), cid: str(b, 'cid', { max: 256 }), mimeType: str(b, 'mimeType', { max: 128 }) };
      });
      const index = p.index;
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= images.length) throw invalid('index must point into images');
      // One message's images, as the host's viewer shows them.
      const m = mustFind(images[0].uri);
      const cids = new Set((m.images ?? []).map((i) => i.cid));
      if (images.some((i) => i.uri !== m.uri || !cids.has(i.cid))) throw invalid('images must be one record’s images');
      deps.openImages(m, images, index);
    },
    'menu.open': (p) => deps.openMenu(mustFind(str(p, 'uri', {}))),
    'links.open': async (p) => {
      const url = str(p, 'url', { max: 8192 });
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw invalid('url must be an absolute URL');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw invalid('Only http and https links open');
      return { opened: await deps.openLink(parsed.href) };
    },
  };

  return {
    init,
    forget: (match) => {
      const gone = [...served.values()].filter(match).map((m) => m.uri);
      for (const uri of gone) served.delete(uri);
      return gone;
    },
    handle: async (method, params) => {
      const run = handlers[method];
      if (run) return run(obj(params ?? {}));
      if (LATER.has(method)) throw new ViewerApiError('Unsupported', `${method} isn't in this version of bspoke`);
      throw new ViewerApiError('Unsupported', `Unknown method ${method}`);
    },
  };
}

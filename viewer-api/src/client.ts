// `bspoke.js`: the client the host injects as `window.bspoke` before the
// viewer's own scripts run. Viewers call it instead of handling envelopes.

import type {
  ApiError,
  EventEnvelope,
  EventName,
  Events,
  HostEnvelope,
  Init,
  ListRecordsParams,
  Method,
  Params,
  PongEnvelope,
  RequestEnvelope,
  Result,
} from './protocol.ts';
import { API_VERSION } from './protocol.ts';
import type { BlobView, ComposerMenuItem, Nsid, RecordUri, RecordView, StrongRef } from './types.ts';

/** A rejected request. */
export class BspokeError extends Error {
  readonly error: ApiError['error'];
  constructor(e: ApiError) {
    super(e.message ?? e.error);
    this.name = 'BspokeError';
    this.error = e.error;
  }
}

export type Unsubscribe = () => void;

export interface Bspoke {
  /** Call once, after registering event handlers. */
  ready(): Promise<Init>;
  on<E extends EventName>(event: E, handler: (data: Events[E]) => void): Unsubscribe;
  log(level: 'info' | 'warn' | 'error', message: string): void;

  records: {
    list<V = unknown>(params: ListRecordsParams): Promise<{ records: RecordView<V>[]; cursor?: string }>;
    get<V = unknown>(uri: RecordUri): Promise<RecordView<V>>;
    create(collection: Nsid, value: unknown): Promise<{ uri: RecordUri; cid: string; sendId: string }>;
    update(uri: RecordUri, value: unknown): Promise<{ cid: string; sendId: string }>;
    delete(uri: RecordUri): Promise<{ sendId: string }>;
  };
  members: { list(cursor?: string): Promise<Result<'members.list'>> };
  group: { get(): Promise<Result<'group.get'>> };
  blobs: {
    /** A `data:` URL for the blob. */
    get(blob: Pick<BlobView, 'uri' | 'cid'>): Promise<string>;
  };
  reactions: {
    add(subject: StrongRef, emoji: string): Promise<void>;
    remove(subject: RecordUri, emoji: string): Promise<void>;
  };
  sends: {
    retry(id: string): Promise<void>;
    discard(id: string): Promise<void>;
  };
  composer: {
    focus(): Promise<void>;
    setDraft(text: string): Promise<void>;
    attachRecord(record: StrongRef, text?: string): Promise<void>;
    setVisible(visible: boolean): Promise<void>;
    addMenuItem(item: ComposerMenuItem): Promise<void>;
    removeMenuItem(id: string): Promise<void>;
  };
  images: { open(images: BlobView[], index: number): Promise<void> };
  menu: { open(uri: RecordUri): Promise<void> };
  read: { mark(uri: RecordUri): Promise<void> };
  links: { open(url: string): Promise<boolean> };
  viewers: { open(uri: RecordUri): Promise<void> };
}

/** How the client reaches the host. In the app: `ReactNativeWebView.postMessage`. */
export interface Transport {
  send(json: string): void;
}

/**
 * Builds the client. The host's injected script calls this with the web
 * view's transport and exposes `receive` as `window.__bspoke.receive`.
 */
export function createClient(transport: Transport): { bspoke: Bspoke; receive: (m: HostEnvelope) => void } {
  // Captured now, so a viewer that patches globals later can't break the
  // heartbeat (the host would replace it) or the requests.
  const stringify = JSON.stringify;
  let nextId = 1;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const handlers = new Map<EventName, Set<(data: never) => void>>();

  function call<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    const id = nextId++;
    const env: RequestEnvelope<M> = { bspoke: API_VERSION, kind: 'request', id, method, params };
    return new Promise<Result<M>>((resolve, reject) => {
      waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      transport.send(stringify(env));
    });
  }

  function receive(m: HostEnvelope) {
    if (!m || m.bspoke !== API_VERSION) return;
    if (m.kind === 'ping') {
      const pong: PongEnvelope = { bspoke: API_VERSION, kind: 'pong', n: m.n };
      transport.send(stringify(pong));
    } else if (m.kind === 'response') {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.ok) w.resolve(m.result);
      else w.reject(new BspokeError(m.error));
    } else if (m.kind === 'event') {
      const e = m as EventEnvelope;
      handlers.get(e.event)?.forEach((h) => {
        try {
          (h as (d: unknown) => void)(e.data);
        } catch (err) {
          bspoke.log('error', `handler for ${e.event} threw: ${String(err)}`);
        }
      });
    }
  }

  const none = {} as Record<string, never>;
  const bspoke: Bspoke = {
    ready: () => call('viewer.ready', none),
    on(event, handler) {
      let set = handlers.get(event);
      if (!set) handlers.set(event, (set = new Set()));
      const h = handler as (data: never) => void;
      set.add(h);
      return () => void set.delete(h);
    },
    log: (level, message) => void call('viewer.log', { level, message }).catch(() => {}),
    records: {
      list: (params) => call('records.list', params) as never,
      get: (uri) => call('records.get', { uri }) as never,
      create: (collection, value) => call('records.create', { collection, value }),
      update: (uri, value) => call('records.update', { uri, value }),
      delete: (uri) => call('records.delete', { uri }),
    },
    members: { list: (cursor) => call('members.list', { cursor }) },
    group: { get: () => call('group.get', none) },
    blobs: { get: async ({ uri, cid }) => (await call('blobs.get', { uri, cid })).dataUrl },
    reactions: {
      add: (subject, emoji) => call('reactions.add', { subject, emoji }),
      remove: (subject, emoji) => call('reactions.remove', { subject, emoji }),
    },
    sends: {
      retry: (id) => call('sends.retry', { id }),
      discard: (id) => call('sends.discard', { id }),
    },
    composer: {
      focus: () => call('composer.focus', none),
      setDraft: (text) => call('composer.setDraft', { text }),
      attachRecord: (record, text) => call('composer.attachRecord', { record, text }),
      setVisible: (visible) => call('composer.setVisible', { visible }),
      addMenuItem: (item) => call('composer.addMenuItem', item),
      removeMenuItem: (id) => call('composer.removeMenuItem', { id }),
    },
    images: { open: (images, index) => call('images.open', { images, index }) },
    menu: { open: (uri) => call('menu.open', { uri }) },
    read: { mark: (uri) => call('read.mark', { uri }) },
    links: { open: async (url) => (await call('links.open', { url })).opened },
    viewers: { open: (uri) => call('viewers.open', { uri }) },
  };
  return { bspoke, receive };
}

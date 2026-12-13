// Reactions (M7 T4): the logic behind tapping an emoji on a message, kept
// free of React so it can be tested on its own (test/reactions.test.ts).
//
// Each tap changes what you want for one message and emoji (on or off). The
// app shows that over the backend's counts until the backend agrees, and
// queues the writes it takes: a create under a record key chosen here (so a
// retry can't make a second reaction), or a delete of each of your records
// for that emoji. Writes go out in order, so a take-back made before its
// create was sent still deletes the right record.
import type { MessageView } from '@/lib/api';

export type ReactionView = NonNullable<MessageView['reactions']>[number];
type Reactor = ReactionView['reactors'][number];

/** What you last asked for on one message and emoji. */
export type Wanted = { uri: string; emoji: string; on: boolean; rkey?: string };

/** A queued write. started: it has been tried at least once (it may have reached the PDS). */
export type ReactOp = {
  id: string;
  kind: 'create' | 'delete';
  uri: string;
  cid: string;
  emoji: string;
  rkey: string;
  started: boolean;
};

// How many people are in reactors (one person can have two records).
const people = (reactors: ReactionView['reactors']) => new Set(reactors.map((p) => p.did)).size;

export const reactionKey = (uri: string, emoji: string) => `${uri}\n${emoji}`;

/** Your record keys for emoji on m, as m reports them. */
export function myRkeys(m: MessageView, emoji: string, me: string): string[] {
  const r = m.reactions?.find((x) => x.emoji === emoji);
  return r ? r.reactors.filter((p) => p.did === me).map((p) => p.rkey) : [];
}

export const isMine = (m: MessageView, emoji: string, me: string) => myRkeys(m, emoji, me).length > 0;

/** m with what you want shown over the backend's reactions. */
export function withWanted(m: MessageView, me: string, wanted: Map<string, Wanted>): MessageView {
  let reactions = m.reactions ?? [];
  let changed = false;
  for (const w of wanted.values()) {
    if (w.uri !== m.uri || isMine({ ...m, reactions }, w.emoji, me) === w.on) continue;
    changed = true;
    if (w.on) {
      const i = reactions.findIndex((r) => r.emoji === w.emoji);
      const me1 = { did: me, rkey: w.rkey ?? '' } as Reactor;
      reactions =
        i < 0
          ? [...reactions, { emoji: w.emoji, count: 1, reactors: [me1] }]
          : reactions.map((r, j) => (j === i ? { ...r, count: people([...r.reactors, me1]), reactors: [...r.reactors, me1] } : r));
    } else {
      reactions = reactions
        .map((r) => {
          if (r.emoji !== w.emoji) return r;
          const reactors = r.reactors.filter((p) => p.did !== me);
          return { ...r, count: people(reactors), reactors };
        })
        .filter((r) => r.reactors.length > 0);
    }
  }
  if (!changed) return m;
  return { ...m, reactions: reactions.length ? reactions : undefined };
}

/**
 * Drops what you want once the backend shows it and no write for it is
 * still queued (so an older record still being deleted can't count as
 * agreement). Returns the same map if nothing changed.
 */
export function settle(wanted: Map<string, Wanted>, loaded: MessageView[], me: string, ops: ReactOp[]): Map<string, Wanted> {
  if (wanted.size === 0) return wanted;
  const byUri = new Map(loaded.map((m) => [m.uri, m]));
  const pending = new Set(ops.map((o) => reactionKey(o.uri, o.emoji)));
  let next = wanted;
  for (const [key, w] of wanted) {
    const m = byUri.get(w.uri);
    if (!m || pending.has(key) || isMine(m, w.emoji, me) !== w.on) continue;
    if (next === wanted) next = new Map(wanted);
    next.delete(key);
  }
  return next;
}

/**
 * Plans a tap on emoji. shown is the message as displayed (with what you
 * want over it), backend is the backend's copy, and rkey is a fresh record
 * key for a create. Returns what you now want and the new write queue.
 */
export function planToggle(
  shown: MessageView,
  backend: MessageView,
  emoji: string,
  me: string,
  ops: ReactOp[],
  rkey: string,
): { wanted: Wanted; ops: ReactOp[] } {
  const base = { uri: backend.uri, cid: backend.cid ?? '', emoji };
  if (!isMine(shown, emoji, me)) {
    return {
      wanted: { uri: backend.uri, emoji, on: true, rkey },
      ops: [...ops, { ...base, id: `c:${rkey}`, kind: 'create', rkey, started: false }],
    };
  }
  // Taking back: a create that never went out is simply dropped; every
  // other record of yours for this emoji gets a delete: the backend's, a
  // queued create that may have reached the PDS, and one that was sent but
  // that the backend doesn't show yet (only what's shown still has its key).
  const mine = (o: ReactOp) => o.uri === backend.uri && o.emoji === emoji;
  const unsent = (o: ReactOp) => mine(o) && o.kind === 'create' && !o.started;
  const dropped = new Set(ops.filter(unsent).map((o) => o.rkey));
  const kept = ops.filter((o) => !unsent(o));
  const deleting = new Set(kept.filter((o) => mine(o) && o.kind === 'delete').map((o) => o.rkey));
  const rkeys = [...myRkeys(backend, emoji, me), ...myRkeys(shown, emoji, me), ...kept.filter((o) => mine(o) && o.kind === 'create').map((o) => o.rkey)];
  const deletes = [...new Set(rkeys)]
    .filter((k) => k && !deleting.has(k) && !dropped.has(k))
    .map((k): ReactOp => ({ ...base, id: `d:${k}`, kind: 'delete', rkey: k, started: false }));
  return { wanted: { uri: backend.uri, emoji, on: false }, ops: [...kept, ...deletes] };
}

// Which viewer a channel shows (M11 T9, D1): the pure rules, so the tests can
// run them in Node. The store is src/lib/viewer-choices.ts.

/** The native chat screen's ID, offered beside the built-in viewers for 1.3.0 (M11-D4). */
export const CLASSIC = 'classic';
export const DEFAULT = 'default';

export type ViewerOption = { id: string; name: string };

/** What the switcher lists: the built-in viewers (default first), then Classic. */
export function viewerOptions(builtIns: readonly ViewerOption[]): ViewerOption[] {
  return [...builtIns.map(({ id, name }) => ({ id, name })), { id: CLASSIC, name: 'Classic' }];
}

export const choiceKey = (space: string, topic: string) => `${space}#${topic}`;

/**
 * A channel's viewer: the one chosen, if this app has it, else the default
 * (a choice made in a newer version, or a viewer since removed).
 */
export function chosenViewer(choices: Readonly<Record<string, string>>, space: string, topic: string, known: readonly string[]): string {
  const id = choices[choiceKey(space, topic)];
  return id && (id === CLASSIC || known.includes(id)) ? id : DEFAULT;
}

/** What the backend is told for a choice: the default is no choice at all. */
export const stored = (id: string): string | undefined => (id === DEFAULT ? undefined : id);

export type Synced = {
  /** The backend's choices as last fetched, and this device's since. */
  choices: Record<string, string>;
  /** Changes not yet sent (null: cleared), by key. */
  pending: Record<string, string | null>;
};

/** The backend's list with this device's unsent changes on top. */
export function merge(server: readonly { space: string; topic: string; viewer: string }[], pending: Readonly<Record<string, string | null>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of server) out[choiceKey(c.space, c.topic)] = c.viewer;
  for (const [k, v] of Object.entries(pending)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** Records a choice made on this device: shown at once, sent when it can be. */
export function choose(s: Synced, space: string, topic: string, id: string): Synced {
  const k = choiceKey(space, topic);
  const choices = { ...s.choices };
  if (id === DEFAULT) delete choices[k];
  else choices[k] = id;
  return { choices, pending: { ...s.pending, [k]: stored(id) ?? null } };
}

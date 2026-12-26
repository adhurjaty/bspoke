/** The part of a group the opener needs (a Group from getGroups fits). */
export type Pickable = { space: string };

/**
 * The group the app opens on: the one last looked at if it's still among
 * groups (it may have been left or removed), else the first (getGroups
 * lists newest first, so with one group, that one). Null with no groups.
 */
export function pickGroup<G extends Pickable>(groups: readonly G[], last: string | undefined): G | null {
  return groups.find((g) => g.space === last) ?? groups[0] ?? null;
}

/** Someone as the API names them: an alias (M8-D5) and a verified handle are both optional. */
export type Person = { did: string; handle?: string; displayName?: string };

/** How bspoke names someone: their alias, else @handle, else their DID. */
export function personName(p: Person): string {
  return p.displayName || (p.handle ? `@${p.handle}` : p.did);
}

/**
 * The name with the handle beside it, where it matters who someone really
 * is (the member list, reports, the message sheet): an alias can be copied,
 * a handle can't.
 */
export function personNameWithHandle(p: Person): string {
  if (p.displayName && p.handle) return `${p.displayName} (@${p.handle})`;
  return personName(p);
}

/** A short name for tight spots (the header): the alias, or the handle's first label. */
export function shortName(displayName: string | null | undefined, handle: string | null | undefined): string {
  return displayName || (handle ? handle.split('.')[0] : 'You');
}

/** The longest alias the API takes (in characters as people count them). */
export const MAX_DISPLAY_NAME = 64;

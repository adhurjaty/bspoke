import type { AppSession } from '@/lib/app-session';

// Our PDS allows 3 to 18 characters before the domain.
const MIN = 3;
const MAX = 18;

/** Problem with the part before the domain, or null if it looks valid. */
export function handleProblem(name: string): string | null {
  if (name.length < MIN) return `At least ${MIN} characters.`;
  if (name.length > MAX) return `At most ${MAX} characters.`;
  if (!/^[a-z0-9-]+$/.test(name)) return 'Use lowercase letters, numbers and hyphens.';
  if (name.startsWith('-') || name.endsWith('-')) return "Can't start or end with a hyphen.";
  return null;
}

/** Splits alice.bspoke.social into ['alice', 'bspoke.social']. */
export function splitHandle(handle: string): [string, string] {
  const dot = handle.indexOf('.');
  return dot < 0 ? [handle, ''] : [handle.slice(0, dot), handle.slice(dot + 1)];
}

export async function getHandle(session: AppSession): Promise<string> {
  const res = await session.fetchHandler('/xrpc/com.atproto.server.getSession');
  if (!res.ok) throw new Error(`getSession: ${res.status}`);
  const { handle } = (await res.json()) as { handle: string };
  return handle;
}

/** Changes the account's handle on its PDS. Throws an Error with a user-facing message. */
export async function updateHandle(session: AppSession, handle: string): Promise<void> {
  const res = await session.fetchHandler('/xrpc/com.atproto.identity.updateHandle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ handle }),
  });
  if (res.ok) return;
  const body = await res.json().catch(() => ({}));
  if (body.error === 'HandleNotAvailable') {
    throw new Error(/reserved/i.test(body.message ?? '') ? "That handle is reserved." : 'That handle is taken.');
  }
  if (body.error === 'InvalidHandle' || body.error === 'InvalidRequest') throw new Error("That handle isn't allowed.");
  throw new Error("Couldn't change your handle. Try again.");
}

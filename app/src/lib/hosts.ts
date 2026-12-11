// Bluesky-hosted accounts can't use bspoke yet (decided 2026-12-05): Bluesky
// hasn't enabled Spaces for most of them, so they couldn't write to a group.
// The backend refuses them too (serviceauth.RejectBlueskyHosted); this check
// stops them before the browser sign-in instead of after it.

import { PDS_URL } from '@/lib/password-session';

export class UnsupportedHostError extends Error {
  constructor() {
    super('Bluesky-hosted accounts are not supported yet');
    this.name = 'UnsupportedHostError';
  }
}

/** Whether a PDS or OAuth server URL is Bluesky's (bsky.social or *.bsky.network). */
export function isBlueskyHost(endpoint: string): boolean {
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    return host === 'bsky.social' || host.endsWith('.bsky.social') || host.endsWith('.bsky.network');
  } catch {
    return false;
  }
}

/** Whether a PDS or OAuth server URL is bspoke's own PDS. */
export function isOurHost(endpoint: string): boolean {
  try {
    return new URL(endpoint).hostname.toLowerCase() === new URL(PDS_URL).hostname.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Throws UnsupportedHostError if the handle's account is hosted by Bluesky.
 * Lookup failures are ignored: the OAuth sign-in reports bad handles itself,
 * and the backstop after sign-in still checks the authorization server.
 */
export async function assertSupportedHost(handle: string): Promise<void> {
  const pds = await lookupPDS(handle).catch(() => null);
  if (pds && isBlueskyHost(pds)) throw new UnsupportedHostError();
}

async function lookupPDS(handle: string): Promise<string | null> {
  const did = handle.startsWith('did:') ? handle : await resolveHandle(handle);
  const docURL = did.startsWith('did:plc:')
    ? `https://plc.directory/${did}`
    : did.startsWith('did:web:')
      ? `https://${did.slice('did:web:'.length)}/.well-known/did.json`
      : null;
  if (!docURL) return null;
  const doc = await getJSON(docURL);
  const services: { id?: string; serviceEndpoint?: unknown }[] = Array.isArray(doc?.service) ? doc.service : [];
  const pds = services.find((s) => s.id === '#atproto_pds' || s.id === `${did}#atproto_pds`);
  return typeof pds?.serviceEndpoint === 'string' ? pds.serviceEndpoint : null;
}

// Same resolver the OAuth client uses (handleResolver in oauth.ts).
async function resolveHandle(handle: string): Promise<string> {
  const out = await getJSON(
    `https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
  );
  if (typeof out?.did !== 'string') throw new Error('handle not resolved');
  return out.did;
}

async function getJSON(url: string): Promise<any> {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

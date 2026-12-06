import * as SecureStore from 'expo-secure-store';

import type { AppSession } from '@/lib/app-session';

// Google users' accounts live on our PDS; the backend signs them in and hands
// the app an ordinary PDS session (access + refresh token), kept in the
// platform keychain/keystore.
export const PDS_URL = process.env.EXPO_PUBLIC_PDS_URL ?? 'https://pds.bspoke.social';

export type SessionData = { did: string; handle: string; accessJwt: string; refreshJwt: string };

const deletedListeners = new Set<(did: string) => void>();

/** Called when a password session ends without the user signing out (refresh token rejected). */
export function onPasswordSessionDeleted(fn: (did: string) => void): () => void {
  deletedListeners.add(fn);
  return () => deletedListeners.delete(fn);
}

// SecureStore keys allow only letters, digits, '.', '-' and '_'.
const storageKey = (did: string) => `bspoke.session.${did.replace(/[^A-Za-z0-9._-]/g, '_')}`;

export class PasswordSession implements AppSession {
  private refreshing: Promise<void> | null = null;

  private constructor(private data: SessionData) {}

  get did() {
    return this.data.did;
  }

  static async create(data: SessionData): Promise<PasswordSession> {
    await SecureStore.setItemAsync(storageKey(data.did), JSON.stringify(data));
    return new PasswordSession(data);
  }

  static async restore(did: string): Promise<PasswordSession | null> {
    const raw = await SecureStore.getItemAsync(storageKey(did));
    return raw ? new PasswordSession(JSON.parse(raw)) : null;
  }

  fetchHandler = async (pathname: string, init?: RequestInit): Promise<Response> => {
    const res = await this.send(pathname, init);
    if (!(await accessExpired(res))) return res;
    await this.refresh();
    return this.send(pathname, init);
  };

  async signOut(): Promise<void> {
    try {
      await fetch(`${PDS_URL}/xrpc/com.atproto.server.deleteSession`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.data.refreshJwt}` },
      });
    } catch {
      // Offline: the tokens are dropped locally regardless.
    } finally {
      await SecureStore.deleteItemAsync(storageKey(this.data.did));
    }
  }

  private send(pathname: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${this.data.accessJwt}`);
    return fetch(new URL(pathname, PDS_URL).toString(), { ...init, headers });
  }

  // One refresh at a time: concurrent calls wait for the same one.
  private refresh(): Promise<void> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    const res = await fetch(`${PDS_URL}/xrpc/com.atproto.server.refreshSession`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.data.refreshJwt}` },
    });
    if (res.status === 400 || res.status === 401) {
      // Refresh token expired or revoked: the session is over.
      await SecureStore.deleteItemAsync(storageKey(this.data.did));
      deletedListeners.forEach((fn) => fn(this.data.did));
      throw new Error('session expired; sign in again');
    }
    if (!res.ok) throw new Error(`refreshSession: ${res.status}`);
    const next = (await res.json()) as SessionData;
    this.data = { did: next.did, handle: next.handle, accessJwt: next.accessJwt, refreshJwt: next.refreshJwt };
    await SecureStore.setItemAsync(storageKey(this.data.did), JSON.stringify(this.data));
  }
}

async function accessExpired(res: Response): Promise<boolean> {
  if (res.status === 401) return true;
  if (res.status !== 400) return false;
  const body = await res.clone().json().catch(() => ({}));
  return body.error === 'ExpiredToken';
}

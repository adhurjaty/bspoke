import { useEffect, useMemo, useState } from 'react';

import { cachedServiceAuth } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';

const GET_IMAGE = 'social.bspoke.chat.getImage';
// Renewed this long before it expires (cachedServiceAuth reuses it until a
// minute before, so this asks just after that).
const RENEW_BEFORE_MS = 55_000;

/**
 * The Authorization header for image loads (getImage, or lxm such as
 * getIcon), or null until there's
 * a token. It's renewed before it expires; images already loaded stay
 * cached by CID, so a new token doesn't reload them.
 */
export function useImageAuth(session: AppSession | null, lxm: string = GET_IMAGE): Record<string, string> | null {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    if (!session) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const get = () =>
      cachedServiceAuth(session, lxm).then(
        ({ token: t, expires }) => {
          if (!live) return;
          setToken(t);
          timer = setTimeout(get, Math.max(expires - Date.now() - RENEW_BEFORE_MS, 5_000));
        },
        () => {
          if (live) timer = setTimeout(get, 10_000); // no connection: try again
        },
      );
    get();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, lxm]);
  return useMemo(() => (token ? { authorization: `Bearer ${token}` } : null), [token]);
}

import { useEffect, useState } from 'react';

import { ApiError, getInvitePreview } from '@/lib/api';

export type InvitePreview =
  | { status: 'loading' }
  | { status: 'ok'; name: string }
  | { status: 'invalid' }
  | { status: 'error' };

/** The group name behind an invite code, for "Join <name>". */
export function useInvitePreview(code: string | null): InvitePreview {
  // Results are kept with their code, so a new code reads as loading
  // until its own answer arrives.
  const [result, setResult] = useState<{ code: string; preview: InvitePreview } | null>(null);
  useEffect(() => {
    if (!code) return;
    let live = true;
    getInvitePreview(code).then(
      ({ name }) => live && setResult({ code, preview: { status: 'ok', name } }),
      (e) =>
        live &&
        setResult({ code, preview: { status: e instanceof ApiError && e.status === 404 ? 'invalid' : 'error' } }),
    );
    return () => {
      live = false;
    };
  }, [code]);
  return result && result.code === code ? result.preview : { status: 'loading' };
}

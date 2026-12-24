import { useState } from 'react';
import { createMMKV } from 'react-native-mmkv';

/** Bump when the terms change in a way people must agree to again. */
export const TERMS_VERSION = '2026-12-24';
export const TERMS_URL = 'https://bspoke.social/terms';
export const PRIVACY_URL = 'https://bspoke.social/privacy';

const store = createMMKV({ id: 'bspoke.terms' });

/**
 * Whether this account agreed to the current terms on this device (App
 * Store guideline 1.2 asks for agreement before seeing others' content),
 * and the agreeing.
 */
export function useTermsAccepted(did: string | null): [boolean, () => void] {
  // State, not just the store: the React Compiler memoizes the store read
  // on did, so agreeing must change state to show the app.
  const [agreed, setAgreed] = useState<string | null>(null);
  const accepted = did !== null && (agreed === did || store.getString(did) === TERMS_VERSION);
  const accept = () => {
    if (did === null) return;
    store.set(did, TERMS_VERSION);
    setAgreed(did);
  };
  return [accepted, accept];
}

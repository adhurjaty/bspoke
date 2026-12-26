import { createMMKV } from 'react-native-mmkv';

// The top-level group each account last looked at on this device, by DID.
const store = createMMKV({ id: 'bspoke.last-group' });

export function lastGroup(did: string): string | undefined {
  return store.getString(did);
}

export function setLastGroup(did: string, space: string): void {
  store.set(did, space);
}

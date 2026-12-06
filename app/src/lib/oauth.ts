import { ExpoOAuthClient, oauthClientMetadataSchema } from '@atproto/oauth-client-expo';

// Single source of truth: the file bspoke.social serves as our client_id.
import metadataJson from '../../../deploy/web/public/oauth-client-metadata.json';

// Parsed (not cast) so a malformed metadata file fails loudly at startup.
const clientMetadata = oauthClientMetadataSchema.parse(metadataJson);

/**
 * The backend methods the app asks for (its rpc: scopes; adding a method adds
 * one). Only these are compared with a session's grant: the PDS rewrites the
 * space: scope (it adds the collections), but returns rpc: scopes verbatim.
 */
export const requiredScopes: readonly string[] = (clientMetadata.scope ?? '')
  .split(' ')
  .filter((s) => s.startsWith('rpc:'));

type DeletedListener = (did: string) => void;
const deletedListeners = new Set<DeletedListener>();

/** Calls fn when a stored session is deleted (revoked, expired or refresh failed). */
export function onSessionDeleted(fn: DeletedListener): () => void {
  deletedListeners.add(fn);
  return () => deletedListeners.delete(fn);
}

export const oauthClient = new ExpoOAuthClient({
  clientMetadata,
  handleResolver: 'https://bsky.social',
  onSessionDeleted: (did) => deletedListeners.forEach((fn) => fn(did)),
});

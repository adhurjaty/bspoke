/**
 * What the app needs from a signed-in session, whichever way the user signed
 * in: atproto OAuth (OAuthSession) or Google (PasswordSession, a session on
 * our PDS that the backend created).
 */
export interface AppSession {
  readonly did: string;
  /** Calls the user's PDS: pathname like /xrpc/<nsid>, with auth added. */
  fetchHandler(pathname: string, init?: RequestInit): Promise<Response>;
  signOut(): Promise<void>;
}

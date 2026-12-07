import { ApiError } from '@/lib/api';

// Backend errors whose message is written for the user (see the lexicons).
const USER_FACING = new Set(['GroupCreationNotAllowed', 'NotGroupOwner', 'GroupNotFound', 'InvalidInvite', 'InviteRequired', 'MessageNotFound']);

/** A short, user-facing message for a failed backend call. */
export function apiErrorMessage(e: unknown, action: string): string {
  if (__DEV__) console.warn(`${action} failed:`, e instanceof ApiError ? `${e.status} ${e.error}: ${e.message}` : e);
  if (e instanceof ApiError) {
    if (USER_FACING.has(e.error)) return e.message;
    if (e.status === 401 || e.status === 403) {
      // Usually a session from before the app asked for this permission.
      return `Couldn't ${action}: sign out and sign in again to give bspoke access.`;
    }
    if (e.status === 400) return e.message;
  }
  if (e instanceof TypeError) return `Couldn't ${action}: check your connection and try again.`;
  return `Couldn't ${action}. Try again.`;
}

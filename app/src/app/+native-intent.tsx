import { inviteCodeFromLink, setPendingInvite } from '@/lib/invite';

// Every link the app is opened with passes through here first.
//
// - The OAuth redirect (social.bspoke:/oauth/callback?...): on Android, Expo
//   Router also receives it and has no route for it ("Unmatched Route"); the
//   OAuth client handles the redirect itself, so the router should ignore it.
// - Invite links: the code is saved for the join flow (which runs after
//   sign-in if needed; see app/_layout.tsx), and the app opens on Groups.
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  const code = inviteCodeFromLink(path);
  if (code) {
    setPendingInvite(code);
    return '/groups';
  }
  try {
    if (new URL(path, 'social.bspoke://').pathname.replace(/^\/+/, '') === 'oauth/callback') {
      // Stay on the current screen; if the redirect cold-started the app
      // (the OS killed it while the browser was open), start at home.
      return initial ? '/' : null;
    }
  } catch {
    // Not a URL we understand: let the router handle it.
  }
  return path;
}

// The OAuth redirect (social.bspoke:/oauth/callback?...) comes back as a deep
// link. On Android, Expo Router also receives it and has no route for it
// ("Unmatched Route"); the OAuth client handles the redirect itself, so the
// router should ignore it.
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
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

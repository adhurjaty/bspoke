import { router } from 'expo-router';

/**
 * Opens a group's screen: a top-level group becomes the drawer's main
 * screen (closing whatever is pushed over it); a subgroup is pushed, so
 * back returns to where it was opened from.
 */
export function openGroup(g: { space: string; parent?: string }) {
  if (g.parent) router.push({ pathname: '/subgroup/[space]', params: { space: g.space } });
  else router.navigate({ pathname: '/g/[space]', params: { space: g.space } });
}

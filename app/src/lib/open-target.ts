import { router } from 'expo-router';

import { getGroups } from '@/lib/api';
import type { AppSession } from '@/lib/app-session';
import { locate } from '@/lib/locate';

/**
 * Where a push tap goes: a topic's chat (at the message, uri, if it's in that
 * space), or (kind "report") a group's reports.
 */
export type PushTarget = { space: string; topic?: string; kind?: string; uri?: string };

// A tap that arrives while the opener is showing (a cold start) waits here
// for the opener, which opens it instead of the last group; otherwise the
// two navigations would race.
let pending: PushTarget | null = null;
let openerMounted = false;
const listeners = new Set<() => void>();

export function setOpenerMounted(mounted: boolean): void {
  openerMounted = mounted;
}

export function isOpenerMounted(): boolean {
  return openerMounted;
}

export function setPendingTarget(t: PushTarget): void {
  pending = t;
  listeners.forEach((fn) => fn());
}

export function peekPendingTarget(): PushTarget | null {
  return pending;
}

export function takePendingTarget(): PushTarget | null {
  const t = pending;
  pending = null;
  return t;
}

export function onPendingTarget(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Opens a push's destination inside its group, so back leads to the group:
 * the group's screen, then a subgroup's, then the chat or Group settings and
 * Reports. With replace (from the opener) the group replaces the opener.
 * A moderator's report push may be for a group they aren't in: its Reports
 * opens over where they are (over Home from the opener). Otherwise false
 * when the space isn't one of the person's groups.
 */
export async function openTarget(session: AppSession, t: PushTarget, replace = false): Promise<boolean> {
  const { groups } = await getGroups(session);
  const at = locate(groups, t.space);
  if (!at && t.kind === 'report') {
    if (replace) router.replace('/home');
    router.push({ pathname: '/reports', params: { space: t.space } });
    return true;
  }
  if (!at) return false;
  const group = { pathname: '/g/[space]', params: { space: at.top } } as const;
  if (replace) router.replace(group);
  else router.navigate(group);
  if (at.sub) router.push({ pathname: '/subgroup/[space]', params: { space: at.sub } });
  if (t.kind === 'report') {
    router.push({ pathname: '/group-settings', params: { space: t.space } });
    router.push({ pathname: '/reports', params: { space: t.space } });
  } else {
    const focus = t.uri?.startsWith(t.space + '/') ? t.uri : undefined;
    router.push({ pathname: '/chat', params: { space: t.space, topic: t.topic ?? 'general', ...(focus ? { focus } : {}) } });
  }
  return true;
}

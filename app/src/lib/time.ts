const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** "5m", "3h", "2d": how long ago, for a topic's last message. */
export function ago(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / MINUTE));
  if (mins < 60) return `${mins}m`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)}h`;
  return `${Math.round(mins / (24 * 60))}d`;
}

/**
 * A Home item's time: "38m" or "3h" today and within the last day,
 * "Yesterday", then the date ("Dec 24").
 */
export function feedTime(iso: string, now = Date.now()): string {
  const t = new Date(iso);
  const mins = Math.max(0, Math.floor((now - t.getTime()) / MINUTE));
  if (mins < 60) return mins === 0 ? 'now' : `${mins}m`;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (t.getTime() >= today.getTime()) return `${Math.floor(mins / 60)}h`;
  if (t.getTime() >= today.getTime() - DAY) return 'Yesterday';
  return t.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

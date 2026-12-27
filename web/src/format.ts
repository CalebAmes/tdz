const pad = (n: number) => String(n).padStart(2, '0');

/** 3725 -> "01:02:05"; days are folded in as "2d 01:02:05" */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(s / 86400);
  const rest = pad(Math.floor((s % 86400) / 3600)) + ':' + pad(Math.floor((s % 3600) / 60)) + ':' + pad(s % 60);
  return days > 0 ? days + 'd ' + rest : rest;
}

/** local wall clock, "21:04:09" */
export function formatClock(ms: number): string {
  const d = new Date(ms);
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

/**
 * A moment to the minute, on the same 24-hour clock as the top bar: "21:04" when it was today,
 * "2026-11-30 21:04" on any other day. One format for every time of day the app prints — never
 * the browser locale's ("9:04 PM" beside a 24-hour clock).
 */
export function formatMoment(ms: number, now: number): string {
  const d = new Date(ms);
  const today = new Date(now);
  const time = pad(d.getHours()) + ':' + pad(d.getMinutes());
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return sameDay ? time : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + time;
}

/**
 * How long ago something happened, in words a glance takes in: "just now", "4 min ago", "3 h ago",
 * "yesterday", "5 days ago", and from a month on the date itself ("2026-11-02"). Future times
 * (a clock that is off) read as "just now".
 */
export function formatAgo(ms: number, now: number): string {
  const seconds = Math.floor((now - ms) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' h ago';
  const days = Math.floor(seconds / 86400);
  if (days === 1) return 'yesterday';
  if (days < 30) return days + ' days ago';
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

// What the usage of an account looks like: which limit stands for it where there is room for one, how loud it is, and
// every state in words. An unknown number is a dash, never a zero.
import type { UsageAccount, UsageCli, UsageCredits, UsageLimit, UsageReading } from '../../../shared/api.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Older than this, a reading is shown dimmed, with its age. */
const STALE_MS = 20 * MINUTE;
/** From here on it is worth a glance: when it resets is shown too. */
export const WARN_PERCENT = 80;
const HIGH_PERCENT = 95;

export const CLI_NAME: Record<UsageCli, string> = { claude: 'Claude Code', codex: 'Codex' };
const DASH = '-';

export type UsageTone = 'plain' | 'warn' | 'high';

const hasReset = (limit: UsageLimit, now: number) => limit.resetsAt !== null && Date.parse(limit.resetsAt) <= now;

/** How much of it is used; null when that is not known, or was before it reset. */
export const usedPercent = (limit: UsageLimit, now: number): number | null => (hasReset(limit, now) ? null : limit.percent);

/** "42%"; it says 100% only when all of it is used. */
export function percentText(percent: number | null): string {
  if (percent === null) return DASH;
  return (percent > 99 && percent < 100 ? 99 : Math.round(percent)) + '%';
}

/** The CLI's own judgment where it gives one. */
export function limitTone(limit: UsageLimit, now: number): UsageTone {
  const percent = usedPercent(limit, now);
  if (percent === null) return 'plain';
  if (limit.severity !== null) return ({ normal: 'plain', warning: 'warn', critical: 'high' } as const)[limit.severity];
  return percent >= HIGH_PERCENT ? 'high' : percent >= WARN_PERCENT ? 'warn' : 'plain';
}

/** The limit that stands for the account: the one the CLI marks, else the fullest. */
export function leadingLimit(reading: UsageReading, now: number): UsageLimit | null {
  const marked = reading.limits.find((limit) => limit.active);
  if (marked) return marked;
  const fullness = (limit: UsageLimit) => usedPercent(limit, now) ?? -1;
  return reading.limits.reduce<UsageLimit | null>((top, limit) => (top === null || fullness(limit) > fullness(top) ? limit : top), null);
}

/** "2h 10m", "42m", "1m"; in whole minutes, never 0. */
function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  const hours = Math.floor(minutes / 60);
  return [hours > 0 ? hours + 'h' : '', minutes % 60 > 0 ? (minutes % 60) + 'm' : ''].filter(Boolean).join(' ');
}

/** When something resets, on this device's clock: "2h 10m" within a day, "Thu 12 AM" within a week, else "Jan 14, 12 AM". */
export function resetTime(resetsAt: string, now: number): { text: string; within: boolean } {
  const at = Date.parse(resetsAt);
  if (at - now < DAY) return { text: span(at - now), within: true };
  const date = new Date(at);
  const minutes = date.getMinutes();
  const clock = (date.getHours() % 12 || 12) + (minutes > 0 ? ':' + String(minutes).padStart(2, '0') : '') + (date.getHours() < 12 ? ' AM' : ' PM');
  // (seven days from now is the same weekday as today: from there on the date)
  const soon = at - now < 6 * DAY;
  const day = date.toLocaleDateString('en-US', soon ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
  return { text: day + (soon ? ' ' : ', ') + clock, within: false };
}

/** "resets in 2h 10m", "resets Thu 12 AM", "has reset"; "" when the CLI did not say. */
export function resetWords(limit: UsageLimit, now: number): string {
  if (limit.resetsAt === null) return '';
  if (hasReset(limit, now)) return 'has reset';
  const { text, within } = resetTime(limit.resetsAt, now);
  return (within ? 'resets in ' : 'resets ') + text;
}

/** "41m", "3h", "2d" */
function age(ms: number): string {
  return ms < HOUR ? Math.floor(ms / MINUTE) + 'm' : ms < DAY ? Math.floor(ms / HOUR) + 'h' : Math.floor(ms / DAY) + 'd';
}

export const isStale = (reading: UsageReading, now: number) => now - Date.parse(reading.at) > STALE_MS;

/** Why there is no number, in two words. */
function missingWords(account: UsageAccount): string {
  if (account.reading) return account.reading.limits.length === 0 ? 'no limits' : '';
  switch (account.problem?.kind) {
    case 'not-found':
      return 'not found';
    case 'signed-out':
      return 'not signed in';
    case 'no-limits':
      return 'no limits';
    case 'failed':
      return 'not read';
    default:
      return 'reading';
  }
}

export type UsageSummary = {
  id: string;
  cli: UsageCli;
  name: string;
  /** The account's own color; null: the CLI's. */
  color: string | null;
  percent: number | null;
  figure: string;
  tone: UsageTone;
  stale: boolean;
  /** What stands beside the figure: why there is none, how old it is, or, once it is nearly full, when it resets. */
  note: string;
  /** All of it as a sentence. */
  words: string;
};

/** An account in one line. */
export function summaryOf(account: UsageAccount, now: number): UsageSummary {
  const { id, cli, name, color, reading } = account;
  const limit = reading ? leadingLimit(reading, now) : null;
  const stale = reading !== null && isStale(reading, now);
  const percent = limit ? usedPercent(limit, now) : null;
  const old = reading && stale ? age(now - Date.parse(reading.at)) + ' old' : '';
  const reset = limit ? resetWords(limit, now) : '';
  const missing = limit ? '' : missingWords(account);
  const nearlyFull = limit !== null && percent !== null && (percent >= WARN_PERCENT || limitTone(limit, now) !== 'plain');
  const resetsAt = nearlyFull && limit.resetsAt !== null ? resetTime(limit.resetsAt, now) : null;
  const note = missing || (limit && percent === null && reset) || old || (resetsAt ? (resetsAt.within ? 'in ' : '') + resetsAt.text : '');
  const words = [name + ' ' + (missing || (percent === null ? 'not known' : percentText(percent))), reset, old].filter(Boolean).join(', ');
  return { id, cli, name, color, percent, figure: percentText(percent), tone: limit ? limitTone(limit, now) : 'plain', stale, note, words };
}

/** How many accounts fit where there is room for little more than a percent each. */
const LINE_MAX = 2;

/** For such a place: every account while they fit, else the fullest one of each CLI. */
export function summaryLine(accounts: readonly UsageAccount[], now: number): UsageSummary[] {
  if (accounts.length <= LINE_MAX) return accounts.map((account) => summaryOf(account, now));
  const fullest = new Map<UsageCli, UsageSummary>();
  for (const account of accounts) {
    const summary = summaryOf(account, now);
    const other = fullest.get(summary.cli);
    if (!other || (summary.percent ?? -1) > (other.percent ?? -1)) fullest.set(summary.cli, summary);
  }
  return [...fullest.values()];
}

/** What went wrong with the latest try, as a sentence; null when nothing did. */
export function problemWords(account: UsageAccount): string | null {
  const cli = CLI_NAME[account.cli];
  switch (account.problem?.kind) {
    case undefined:
      return null;
    case 'not-found':
      return `The ${account.cli} command was not found.`;
    case 'signed-out':
      return 'Not signed in.';
    case 'no-limits':
      return `This ${cli} login has no plan limits to show. An API key has none.`;
    case 'failed':
      return `Could not read it. ${cli} ${account.problem?.detail ?? 'did not answer'}.`;
  }
}

export function creditsWords(credits: UsageCredits): string {
  if (credits.kind === 'left') return credits.unlimited ? 'Credits: unlimited' : `Credits left: ${credits.amount}`;
  const { currency, amount, cap } = credits;
  const money = (minor: number) => {
    try {
      const format = new Intl.NumberFormat('en-US', { style: 'currency', currency });
      return format.format(minor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
    } catch {
      return minor / 100 + ' ' + currency; // not a currency this browser knows
    }
  };
  return `Paid use: ${money(amount)}` + (cap === null ? '' : ` of ${money(cap)}`);
}

// A usage limit that is used up, as claude meets one: every prompt of that account ends with its message until it resets.
// The word "limit" in a prompt brings it about. All sessions of an account share it, through a file in its folder.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultHome } from './history.ts';
import { configFolder } from './login.ts';

export interface Limit {
  kind: 'session' | 'weekly';
  /** When it resets, in ms since 1970. */
  resetsAt: number;
  /** The first prompt after the reset uses it up again, for as long as before. */
  again: number | null;
}

/** What claude does once it has said so: nothing, ask what to do, or wait for the reset by itself and continue. */
export type AfterLimit = 'stop' | 'menu' | 'wait';

const FILE = 'limit.json';
const DEFAULT_MS = 60_000;
const WEEKLY_MS = 3 * 24 * 60 * 60_000;

const folder = () => configFolder() ?? defaultHome();

/** The limit that was used up last, if any; it may have reset since. */
export function lastLimit(): Limit | null {
  try {
    return JSON.parse(readFileSync(join(folder(), FILE), 'utf8')) as Limit;
  } catch {
    return null;
  }
}

function useUp(limit: Limit): Limit {
  mkdirSync(folder(), { recursive: true });
  writeFileSync(join(folder(), FILE), JSON.stringify(limit));
  return limit;
}

/** The limit this prompt runs into: the one in force, else the one it asks for ("limit", "limit 20s menu", "limit weekly"). */
export function limitFor(prompt: string, now = Date.now()): { limit: Limit; after: AfterLimit } | null {
  const asked = /\blimit\b(?:\s+(\d+)\s*([sm])\b)?/i.exec(prompt);
  const has = (word: string) => new RegExp('\\b' + word + '\\b', 'i').test(prompt);
  const after = has('menu') ? 'menu' : has('wait') ? 'wait' : 'stop';
  const last = lastLimit();
  if (last && last.resetsAt > now) return { limit: last, after };
  if (asked) {
    const ms = has('weekly') ? WEEKLY_MS : asked[1] ? Number(asked[1]) * (asked[2]?.toLowerCase() === 'm' ? 60_000 : 1000) : DEFAULT_MS;
    return { limit: useUp({ kind: has('weekly') ? 'weekly' : 'session', resetsAt: now + ms, again: has('again') ? ms : null }), after };
  }
  return last?.again ? { limit: useUp({ ...last, resetsAt: now + last.again, again: null }), after } : null;
}

/** "3:45pm", or "Mon 12:00am" when that is not today. */
export function resetText(at: number, now = Date.now()): string {
  const date = new Date(at);
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const time = (date.getHours() % 12 || 12) + ':' + minutes + (date.getHours() < 12 ? 'am' : 'pm');
  return date.toDateString() === new Date(now).toDateString() ? time : date.toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + time;
}

export const limitMessage = ({ kind, resetsAt }: Limit) => `You've hit your ${kind} limit · resets ${resetText(resetsAt)}`;

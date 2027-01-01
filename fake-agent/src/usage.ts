// Made-up limits, printed the way the real tools do: claude -p "/usage" and codex app-server.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Flavor } from './engine.ts';
import { createPace, parseSpeed } from './engine.ts';
import { defaultHome } from './history.ts';
import { configFolder, isSignedIn } from './login.ts';
import { lastLimit } from './limit.ts';

export const SCENES = ['normal', 'high', 'past', 'partial', 'none', 'api-key', 'signed-out', 'broken', 'hang'] as const;
export type Scene = (typeof SCENES)[number];

const HOUR = 3600;
/** About as long as asking the server takes. */
const ANSWER_MS = 900;

/** The scene for a tool in "high" or "claude=high,codex=hang"; anything else is the normal one. */
export function sceneIn(text: string, flavor: Flavor): Scene {
  const words = text.trim().split(/[,\s]+/);
  const word = words.find((w) => w.startsWith(flavor + '='))?.slice(flavor.length + 1) ?? words.find((w) => !w.includes('='));
  return SCENES.find((scene) => scene === word) ?? 'normal';
}

/** With CLAUDE_CONFIG_DIR set, claude answers for the account in that folder: its own file "usage", else whether anybody signed in there. */
function currentScene(flavor: Flavor): Scene {
  const folder = flavor === 'claude' ? configFolder() : null;
  let text = process.env.FAKE_AGENT_USAGE ?? '';
  try {
    text ||= readFileSync(join(folder ?? defaultHome(), 'usage'), 'utf8');
  } catch {
    if (!text && folder !== null && !isSignedIn(folder)) return 'signed-out';
  }
  return sceneIn(text, flavor);
}

/** What the account in this folder has used more than the first one, so that two accounts do not look the same. */
function extraPercent(): number {
  const folder = configFolder();
  return folder === null ? 0 : [...folder].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 47, 7) + 3;
}

const print = (message: unknown) => process.stdout.write(JSON.stringify(message) + '\n');
/** Unix time in whole seconds, some hours from now. */
const inHours = (hours: number) => Math.round(Date.now() / 1000 + hours * HOUR);
const isoInHours = (hours: number) => new Date(inHours(hours) * 1000).toISOString();
const answerTime = () => createPace(parseSpeed(process.env.FAKE_AGENT_SPEED) ?? 1).sleep(ANSWER_MS);

/** Only a kill ends it. */
function hang(): Promise<never> {
  process.removeAllListeners('SIGTERM');
  process.on('SIGTERM', () => {});
  setInterval(() => {}, HOUR * 1000);
  return new Promise(() => {});
}

function claudeLimits(scene: Scene): unknown {
  const limit = (kind: string, percent: number, hours: number, rest: object = {}) => ({
    kind, group: kind.split('_')[0], percent, resets_at: isoInHours(hours), scope: null, severity: 'normal', is_active: false, ...rest,
  });
  const model = { scope: { model: { display_name: 'Fable' }, surface: null } };
  switch (scene) {
    case 'high':
      return [
        limit('session', 97, 0.7, { severity: 'critical', is_active: true }),
        limit('weekly_all', 84, 62, { severity: 'warning' }),
        limit('weekly_scoped', 41, 62, model),
      ];
    case 'past':
      return [limit('session', 88, -0.2, { is_active: true }), limit('weekly_all', 31, 62), limit('weekly_scoped', 12, 62, model)];
    case 'partial':
      return [{ kind: 'session', is_active: true }, { kind: 'monthly_team', percent: 52.4, severity: 'odd' }, { percent: 'many', resets_at: 'soon', scope: { surface: 'review' } }, null];
    case 'none':
      return [];
    default: {
      // used up by a prompt with the word "limit"
      const last = lastLimit();
      const full = (kind: string) => last !== null && kind.startsWith(last.kind) && last.resetsAt > Date.now() && { percent: 100, severity: 'critical', resets_at: new Date(last.resetsAt).toISOString() };
      return [
        limit('session', last?.kind === 'session' ? 0 : 42 + extraPercent(), 2.2, { is_active: true, ...full('session') }),
        limit('weekly_all', 23 + extraPercent(), 62, { ...full('weekly_all') }),
        limit('weekly_scoped', 9, 62, model),
      ];
    }
  }
}

/** claude -p "/usage"; resolves with the exit code. */
export async function printClaudeUsage(json: boolean): Promise<number> {
  const scene = currentScene('claude');
  if (scene === 'hang') return hang();
  await answerTime();
  const signedOut = scene === 'signed-out';
  const text = signedOut ? 'Not logged in · Please run /login' : 'Made-up usage of a stand-in agent';
  if (!json) {
    console.log(text);
    return signedOut ? 1 : 0;
  }
  print({ type: 'system', subtype: 'init', cwd: process.cwd(), tools: [] });
  if (scene === 'broken') {
    process.stdout.write('{"type":"assistant","usage_report":{"rate_limits":{"limits":[{"kind":"sess');
    return 1;
  }
  const extra = scene === 'high' ? { is_enabled: true, monthly_limit: 2000, used_credits: 320, utilization: 16, currency: 'USD' } : { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null, currency: null };
  const report = signedOut || scene === 'api-key' ? {} : { usage_report: { session: { total_cost_usd: 0 }, rate_limits: { limits: claudeLimits(scene), extra_usage: extra } } };
  print({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, ...report });
  print({ type: 'result', subtype: 'success', is_error: signedOut, num_turns: 0, result: text, total_cost_usd: 0 });
  return signedOut ? 1 : 0;
}

function codexLimits(scene: Scene): unknown {
  const window = (usedPercent: number, windowDurationMins: number, hours: number) => ({ usedPercent, windowDurationMins, resetsAt: inHours(hours) });
  const bucket = (primary: unknown, secondary: unknown, rest: object = {}) => ({ limitId: 'codex', limitName: null, primary, secondary, credits: null, planType: 'plus', rateLimitReachedType: null, ...rest });
  switch (scene) {
    case 'high':
      return { rateLimits: bucket(window(71, 300, 1.4), window(86, 10080, 90), { credits: { hasCredits: true, unlimited: false, balance: '12.50' } }) };
    case 'past':
      return { rateLimits: bucket(window(93, 300, -0.4), window(38, 10080, 90)) };
    case 'partial':
      return { rateLimits: { primary: { usedPercent: 17 }, secondary: { windowDurationMins: 43200, resetsAt: null }, planType: 'unknown', later: true } };
    case 'none':
      return { rateLimits: bucket(null, null) };
    default: {
      const main = bucket(window(18, 300, 3.6), window(27, 10080, 90));
      return { rateLimits: main, rateLimitsByLimitId: { codex_other: { limitId: 'codex_other', limitName: 'Reviews', primary: window(5, 10080, 90), secondary: null }, codex: main } };
    }
  }
}

/** codex app-server, as far as reading the limits needs it; ends when its stdin does. */
export async function runCodexAppServer(): Promise<number> {
  const scene = currentScene('codex');
  if (scene === 'hang') return hang();
  let greeted = false;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line) as { id?: number; method: string };
    if (id === undefined) continue; // a notification
    const refuse = (code: number, message: string) => print({ id, error: { code, message } });
    if (method === 'initialize') {
      greeted = true;
      print({ id, result: { userAgent: 'fake-codex' } });
    } else if (!greeted) refuse(-32600, 'Not initialized');
    else if (method !== 'account/rateLimits/read') refuse(-32601, 'unknown method ' + method);
    else {
      await answerTime();
      if (scene === 'signed-out') refuse(-32600, 'codex account authentication required to read rate limits');
      else if (scene === 'api-key') refuse(-32600, 'chatgpt authentication required to read rate limits');
      else if (scene === 'broken') {
        process.stdout.write('{"id":' + id + ',"result":{"rateLimits":{"primary":\n');
        process.stdin.destroy(); // still open at the other end, it would keep this running
        return 1;
      } else print({ id, result: codexLimits(scene) });
    }
  }
  return 0;
}

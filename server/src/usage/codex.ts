// Codex's usage: "codex app-server" answers account/rateLimits/read (JSON-RPC, one message per line).
// Documented in the app-server reference; `codex app-server generate-json-schema` prints the exact shape.
import type { UsageCredits, UsageLimit, UsageReading } from "../../../shared/api.ts";
import type { Message, Send } from "./cli-process.ts";
import { number, percent, record, text, time } from "./fields.ts";
import type { Answer } from "./read.ts";

export const CODEX_ARGS = "app-server";

const INITIALIZE = 1;
const READ = 2;
const METHOD_NOT_FOUND = -32601;

export function beginCodex(send: Send): void {
  send({ id: INITIALIZE, method: "initialize", params: { clientInfo: { name: "tdz", title: "TDZ", version: "0" } } });
}

export function onCodexMessage(message: Message, send: Send): Answer | undefined {
  if (message.id !== INITIALIZE && message.id !== READ) return undefined;
  const error = record(message.error);
  if (error) return { problem: problemOf(error) };
  if (message.id === INITIALIZE) {
    send({ method: "initialized" });
    send({ id: READ, method: "account/rateLimits/read" });
    return undefined;
  }
  const reading = parseCodexLimits(message.result);
  return reading ? { reading } : { problem: { kind: "failed", detail: "gave an answer TDZ does not understand" } };
}

function problemOf(error: Message) {
  const words = String(error.message ?? "");
  // "chatgpt authentication required…" is said to an API key, "codex account authentication required…" to nobody at all.
  if (/chatgpt authentication required/i.test(words)) return { kind: "no-limits", detail: null } as const;
  if (/authentication required|not (logged|signed) in|unauthorized/i.test(words)) return { kind: "signed-out", detail: null } as const;
  return { kind: "failed", detail: error.code === METHOD_NOT_FOUND ? "does not know the question; it may need an update" : "answered with an error" } as const;
}

/** Null when there is nothing in it that looks like limits. */
export function parseCodexLimits(result: unknown): Omit<UsageReading, "at"> | null {
  const main = record(record(result)?.rateLimits);
  const byId = Object.entries(record(record(result)?.rateLimitsByLimitId) ?? {}).flatMap(([id, bucket]) => (record(bucket) ? [{ id, bucket: record(bucket)! }] : []));
  // Keyed by id, so without an order of its own: the main one first, the others by name, the same way every time.
  const mainId = text(main?.limitId) ?? "codex";
  const buckets = byId.length > 0 ? byId.sort((a, b) => Number(b.id === mainId) - Number(a.id === mainId) || (a.id < b.id ? -1 : 1)) : main ? [{ id: mainId, bucket: main }] : [];
  if (buckets.length === 0) return null;
  const limits = buckets.flatMap(({ id, bucket }) => {
    const of = id === mainId ? text(bucket.limitName) : (text(bucket.limitName) ?? text(id));
    return ["primary", "secondary"].flatMap((name) => {
      const window = record(bucket[name]);
      return window ? [parseWindow(window, of)] : [];
    });
  });
  const first = (field: string) => [main, ...buckets.map((b) => b.bucket)].map((bucket) => bucket?.[field]).find((value) => value !== null && value !== undefined);
  const plan = text(first("planType"));
  return { plan: plan === "unknown" ? null : plan, limits, credits: parseCredits(record(first("credits"))) };
}

function parseWindow(window: Message, of: string | null): UsageLimit {
  const length = windowName(number(window.windowDurationMins));
  return { name: of ? `${of}, ${length.toLowerCase()}` : length, percent: percent(window.usedPercent), resetsAt: time(window.resetsAt), severity: null, active: false };
}

/** Windows are named by their length: plans differ in which they have. */
function windowName(minutes: number | null): string {
  if (minutes === null || minutes <= 0) return "Limit";
  for (const [unit, size] of [["week", 10080], ["day", 1440], ["hour", 60], ["minute", 1]] as const) {
    if (minutes % size !== 0) continue;
    const count = minutes / size;
    return count === 1 ? (unit === "week" ? "Week" : `1 ${unit}`) : `${count} ${unit}s`;
  }
  return `${Math.round(minutes)} minutes`;
}

function parseCredits(credits: Message | null): UsageCredits | null {
  if (credits?.hasCredits !== true) return null;
  const balance = typeof credits.balance === "number" ? String(credits.balance) : text(credits.balance);
  const unlimited = credits.unlimited === true;
  return balance !== null || unlimited ? { kind: "left", amount: balance, unlimited } : null;
}

// Claude Code's usage: claude -p "/usage" prints it as "usage_report" on one of its messages.
// Documented under SDKUsageReport in the Agent SDK reference, and marked experimental there.
import type { UsageCredits, UsageLimit, UsageReading } from "../../../shared/api.ts";
import type { Message } from "./cli-process.ts";
import { number, percent, record, text, time, words } from "./fields.ts";
import type { Answer } from "./read.ts";

export const CLAUDE_ARGS = '-p "/usage" --output-format stream-json --verbose --no-session-persistence --safe-mode';

const SEVERITIES = ["normal", "warning", "critical"] as const;

export function onClaudeMessage(message: Message): Answer | undefined {
  const report = message.type === "assistant" ? record(message.usage_report) : null;
  if (report) {
    const reading = parseClaudeReport(report);
    return reading ? { reading } : { problem: { kind: "failed", detail: "could not get the limits" } };
  }
  // The last message, and no report came before it.
  if (message.type !== "result") return undefined;
  if (typeof message.result === "string" && /not logged in|\/login\b/i.test(message.result)) return { problem: { kind: "signed-out", detail: null } };
  if (message.is_error === true) return { problem: { kind: "failed", detail: "answered with an error" } };
  return { problem: { kind: "no-limits", detail: null } };
}

/** Null when it holds no usage: Claude Code could not get it. */
export function parseClaudeReport(report: Message): Omit<UsageReading, "at"> | null {
  const usage = record(report.rate_limits);
  const credits = parseCredits(record(usage?.extra_usage));
  if (!Array.isArray(usage?.limits)) return credits ? { plan: null, limits: [], credits } : null;
  return { plan: null, limits: usage.limits.map(record).filter((row) => row !== null).map(parseLimit), credits };
}

function parseLimit(row: Message): UsageLimit {
  return {
    name: nameOf(row),
    percent: percent(row.percent),
    resetsAt: time(row.resets_at),
    severity: SEVERITIES.find((severity) => severity === row.severity) ?? null,
    active: row.is_active === true,
  };
}

function nameOf(row: Message): string {
  const kind = text(row.kind) ?? text(row.group);
  const scope = record(row.scope);
  const scoped = [scope?.model, scope?.surface].map((of) => text(record(of)?.display_name) ?? text(of)).filter((name) => name !== null).join(", ");
  if (kind === "session") return scoped ? `Session, ${scoped}` : "Session";
  if (kind === "weekly_all") return "Week, all models";
  if (kind === "weekly_scoped") return scoped ? `Week, ${scoped}` : "Week, part of it";
  return [kind ? words(kind) : "Limit", scoped].filter(Boolean).join(", ");
}

function parseCredits(extra: Message | null): UsageCredits | null {
  const amount = number(extra?.used_credits);
  if (extra?.is_enabled !== true || amount === null) return null;
  return { kind: "spent", amount, cap: number(extra.monthly_limit), currency: text(extra.currency) ?? "USD" };
}

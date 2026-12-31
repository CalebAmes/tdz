// What the CLIs answer about their limits → a UsageReading. Every field may be missing or something else than expected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { onClaudeMessage, parseClaudeReport } from "../src/usage/claude.ts";
import { beginCodex, onCodexMessage, parseCodexLimits } from "../src/usage/codex.ts";
import type { Message } from "../src/usage/cli-process.ts";

const claudeRow = (row: object) => ({ kind: "session", group: "session", percent: 42, resets_at: "2027-01-01T00:30:00+00:00", scope: null, severity: "normal", is_active: false, ...row });
const claude = (limits: unknown, extra: unknown = null) => parseClaudeReport({ session: {}, rate_limits: { limits, extra_usage: extra } });

test("claude: the limits come out in the CLI's order, with names, times and its own judgment", () => {
  const reading = claude([
    claudeRow({ is_active: true }),
    claudeRow({ kind: "weekly_all", group: "weekly", percent: 84.5, severity: "warning" }),
    claudeRow({ kind: "weekly_scoped", group: "weekly", percent: 0, severity: "critical", scope: { model: { display_name: "Fable" }, surface: null } }),
  ]);
  assert.deepEqual(reading, {
    plan: null,
    credits: null,
    limits: [
      { name: "Session", percent: 42, resetsAt: "2027-01-01T00:30:00.000Z", severity: "normal", active: true },
      { name: "Week, all models", percent: 84.5, resetsAt: "2027-01-01T00:30:00.000Z", severity: "warning", active: false },
      { name: "Week, Fable", percent: 0, resetsAt: "2027-01-01T00:30:00.000Z", severity: "critical", active: false },
    ],
  });
});

test("claude: missing, unknown and wrong fields leave gaps, never a zero", () => {
  const reading = claude([{}, { kind: "session" }, { kind: "monthly_team", percent: "12", resets_at: "soon", severity: "odd", is_active: 1, more: true }, { group: "daily", percent: -1, scope: { surface: { display_name: "Review\u0007" }, model: 3 } }, null, "text"]);
  const gap = { percent: null, resetsAt: null, severity: null, active: false };
  assert.deepEqual(reading?.limits, [{ name: "Limit", ...gap }, { name: "Session", ...gap }, { name: "Monthly team", ...gap }, { name: "Daily, Review", ...gap }]);
  assert.equal(claude([claudeRow({ kind: "x".repeat(500) })])?.limits[0]?.name.length, 60);
});

test("claude: no limits at all is an answer, limits it could not get are not", () => {
  assert.deepEqual(claude([]), { plan: null, limits: [], credits: null });
  assert.equal(claude(null), null);
  assert.equal(claude({ session: 3 }), null);
  assert.equal(parseClaudeReport({ rate_limits: null }), null);
  assert.equal(parseClaudeReport({}), null);
});

test("claude: paid use counts only while it is on", () => {
  const extra = { is_enabled: true, monthly_limit: 2000, used_credits: 320, utilization: 16, currency: "EUR" };
  assert.deepEqual(claude([], extra)?.credits, { kind: "spent", amount: 320, cap: 2000, currency: "EUR" });
  assert.deepEqual(claude([], { is_enabled: true, used_credits: 0 })?.credits, { kind: "spent", amount: 0, cap: null, currency: "USD" });
  assert.equal(claude([], { ...extra, is_enabled: false })?.credits, null);
  assert.equal(claude([], { ...extra, used_credits: null })?.credits, null);
});

test("claude: which message answers, and what an answer without a report means", () => {
  const report = { session: {}, rate_limits: { limits: [claudeRow({})] } };
  assert.equal(onClaudeMessage({ type: "system", subtype: "init" }), undefined);
  assert.equal(onClaudeMessage({ type: "assistant", message: {} }), undefined);
  assert.ok("reading" in onClaudeMessage({ type: "assistant", usage_report: report })!);
  const problem = (message: Message) => (onClaudeMessage(message) as { problem: { kind: string } }).problem.kind;
  assert.equal(problem({ type: "assistant", usage_report: { rate_limits: null } }), "failed");
  assert.equal(problem({ type: "result", is_error: true, result: "Not logged in · Please run /login" }), "signed-out");
  assert.equal(problem({ type: "result", is_error: false, result: "You are using an API key" }), "no-limits");
  assert.equal(problem({ type: "result", is_error: true }), "failed");
});

const window = (usedPercent: unknown, windowDurationMins: unknown, resetsAt: unknown = 1_800_000_000) => ({ usedPercent, windowDurationMins, resetsAt });

test("codex: windows are named by their length, the main limit comes first and the others keep one order", () => {
  const main = { limitId: "codex", limitName: null, primary: window(18, 300), secondary: window(27, 10080), planType: "plus", credits: { hasCredits: true, unlimited: false, balance: "12.50" } };
  const other = (limitId: string, limitName: string | null) => ({ limitId, limitName, primary: window(5, 43200), secondary: null });
  const reading = parseCodexLimits({ rateLimits: main, rateLimitsByLimitId: { z: other("z", null), codex: main, a: other("a", "Reviews") } });
  assert.deepEqual(reading?.limits.map((l) => [l.name, l.percent]), [["5 hours", 18], ["Week", 27], ["Reviews, 30 days", 5], ["z, 30 days", 5]]);
  assert.deepEqual(reading?.limits[0], { name: "5 hours", percent: 18, resetsAt: "2027-01-15T08:00:00.000Z", severity: null, active: false });
  assert.deepEqual([reading?.plan, reading?.credits], ["plus", { kind: "left", amount: "12.50", unlimited: false }]);
});

test("codex: the single view is enough, and a plan with one window shows one", () => {
  const reading = parseCodexLimits({ rateLimits: { primary: window(64, 10080), secondary: null } });
  assert.deepEqual(reading?.limits.map((l) => [l.name, l.percent]), [["Week", 64]]);
  const names = [60, 1440, 90, 20160, null, 0].map((minutes) => parseCodexLimits({ rateLimits: { primary: window(1, minutes) } })?.limits[0]?.name);
  assert.deepEqual(names, ["1 hour", "1 day", "90 minutes", "2 weeks", "Limit", "Limit"]);
});

test("codex: missing and unknown fields leave gaps, never a zero", () => {
  assert.deepEqual(parseCodexLimits({ rateLimits: { primary: {}, secondary: "x", planType: "unknown", credits: { hasCredits: false, balance: "0" } } }), {
    plan: null, credits: null, limits: [{ name: "Limit", percent: null, resetsAt: null, severity: null, active: false }],
  });
  assert.deepEqual(parseCodexLimits({ rateLimits: { primary: null, secondary: null } })?.limits, []);
  for (const nothing of [undefined, null, "x", {}, { rateLimits: null }, { rateLimitsByLimitId: { a: 3 } }]) assert.equal(parseCodexLimits(nothing), null);
});

test("codex: the handshake, and what its refusals mean", () => {
  const sent: Message[] = [];
  const send = (message: Message) => sent.push(message);
  beginCodex(send);
  assert.equal(onCodexMessage({ method: "account/updated", params: {} }, send), undefined);
  assert.equal(onCodexMessage({ id: 1, result: {} }, send), undefined);
  assert.deepEqual(sent.map((m) => m.method), ["initialize", "initialized", "account/rateLimits/read"]);
  assert.ok("reading" in onCodexMessage({ id: 2, result: { rateLimits: { primary: window(1, 300) } } }, send)!);
  const problem = (error: object) => (onCodexMessage({ id: 2, error }, send) as { problem: { kind: string; detail: string | null } }).problem;
  assert.equal(problem({ code: -32600, message: "codex account authentication required to read rate limits" }).kind, "signed-out");
  assert.equal(problem({ code: -32600, message: "chatgpt authentication required to read rate limits" }).kind, "no-limits");
  assert.match(problem({ code: -32601, message: "unknown" }).detail!, /update/);
  // the CLI's own words may name the account, so they are not passed on
  assert.deepEqual(problem({ code: 1, message: "someone@example.com went wrong" }), { kind: "failed", detail: "answered with an error" });
});

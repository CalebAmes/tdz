// bin/tdz-signal, run as the CLIs' hooks run it: what it posts, and that it never fails or hangs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { repoRoot } from "../src/config.ts";

const TOOL = join(repoRoot, "bin", "tdz-signal");

type Received = { method: string; url: string; headers: IncomingHttpHeaders; body: unknown };

/** A stand-in for the TDZ server. `answer`: the status to answer with, or "never". */
async function listener(t: TestContext, answer: number | "never" = 204): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  const server: Server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      received.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: JSON.parse(text) });
      if (answer !== "never") res.writeHead(answer).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

type Run = { code: number | null; stdout: string; stderr: string; ms: number };

/** Runs the tool. `stdin`: text to send and close; "open" leaves a silent pipe open; absent = closed at once. */
function run(args: string[], env: Record<string, string>, stdin?: string | "open"): Promise<Run> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [TOOL, ...args], { env: { PATH: process.env.PATH ?? "", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    if (stdin !== "open") child.stdin.end(stdin ?? "");
  });
}

const session = (url: string) => ({ TDZ_URL: url, TDZ_SESSION_ID: "abcdefghij", TDZ_SIGNAL_TOKEN: "s3cret" });
const quiet = (result: Run) => assert.deepEqual([result.code, result.stdout, result.stderr], [0, "", ""]);

test("posts kind and message with the session's id and token", async (t) => {
  const tdz = await listener(t);
  quiet(await run(["needs-input", "waiting", "for   review"], session(tdz.url)));
  quiet(await run(["turn-done"], session(tdz.url)));
  quiet(await run(["clear", "ignored"], session(tdz.url)));
  assert.deepEqual(tdz.received.map((r) => r.body), [
    { sessionId: "abcdefghij", token: "s3cret", kind: "needs-input", message: "waiting for review" },
    { sessionId: "abcdefghij", token: "s3cret", kind: "turn-done", message: "" },
    { sessionId: "abcdefghij", token: "s3cret", kind: "clear", message: "" },
  ]);
  const first = tdz.received[0]!;
  assert.deepEqual([first.method, first.url, first.headers["x-tdz"], first.headers["content-type"]], ["POST", "/api/signal", "1", "application/json"]);
});

test("claude's hook payload on stdin supplies the message, and the kind when none is named", async (t) => {
  const tdz = await listener(t);
  const notification = JSON.stringify({ hook_event_name: "Notification", message: "Claude needs your permission to use Bash", session_id: "x", cwd: "/tmp" });
  quiet(await run(["needs-input"], session(tdz.url), notification));
  quiet(await run([], session(tdz.url), notification));
  quiet(await run(["turn-done"], session(tdz.url), JSON.stringify({ hook_event_name: "Stop", stop_hook_active: false })));
  quiet(await run([], session(tdz.url), JSON.stringify({ hook_event_name: "Stop" })));
  quiet(await run(["clear"], session(tdz.url), JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "go on" })));
  assert.deepEqual(tdz.received.map((r) => [(r.body as { kind: string }).kind, (r.body as { message: string }).message]), [
    ["needs-input", "Claude needs your permission to use Bash"],
    ["needs-input", "Claude needs your permission to use Bash"],
    ["turn-done", ""],
    ["turn-done", ""],
    ["clear", ""],
  ]);
});

test("which conversation claude is in goes along with every kind, also from hooks with the arguments of an older TDZ", async (t) => {
  const tdz = await listener(t);
  const event = (name: string, more: object = {}) => JSON.stringify({ hook_event_name: name, session_id: "an-id", transcript_path: "/p/an-id.jsonl", cwd: "/tmp", ...more });
  quiet(await run(["clear"], session(tdz.url), event("UserPromptSubmit", { prompt: "private words" })));
  quiet(await run(["turn-done"], session(tdz.url), event("Stop", { background_tasks: [{ id: "1", type: "shell", description: "dev server", command: "npm  run dev" }, { type: "subagent", description: "review" }, 7] })));
  quiet(await run(["session"], session(tdz.url), event("SessionStart", { source: "startup" })));
  const said = tdz.received.map((r) => r.body as { kind: string; message: string; claude: object });
  assert.deepEqual(said.map(({ kind, message, claude }) => [kind, message, claude]), [
    ["clear", "", { event: "UserPromptSubmit", id: "an-id", file: "/p/an-id.jsonl" }],
    ["turn-done", "", { event: "Stop", id: "an-id", file: "/p/an-id.jsonl", tasks: [{ type: "shell", what: "npm run dev" }, { type: "subagent", what: "review" }, { type: "", what: "" }] }],
    ["session", "", { event: "SessionStart", id: "an-id", file: "/p/an-id.jsonl", source: "startup" }],
  ]);
  assert.ok(!JSON.stringify(said).includes("private words"));
});

test("claude's one-minute idle reminder is a finished turn, not a question", async (t) => {
  const tdz = await listener(t);
  quiet(await run(["needs-input"], session(tdz.url), JSON.stringify({ hook_event_name: "Notification", message: "Claude is waiting for your input" })));
  quiet(await run(["needs-input"], session(tdz.url), JSON.stringify({ hook_event_name: "Notification", message: "anything", notification_type: "idle_prompt" })));
  assert.deepEqual(tdz.received.map((r) => [(r.body as { kind: string }).kind, (r.body as { message: string }).message]), [["turn-done", ""], ["turn-done", ""]]);
});

test("claude stopped on a limit, and what it says about waiting for the reset by itself", async (t) => {
  const tdz = await listener(t);
  const said = "You've hit your session limit · resets 3:45pm";
  quiet(await run(["limit"], session(tdz.url), JSON.stringify({ hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: said })));
  quiet(await run([], session(tdz.url), JSON.stringify({ hook_event_name: "StopFailure", error: "server_error", error_details: "overloaded" })));
  for (const type of ["fired", "stale", "disabled"]) quiet(await run(["needs-input"], session(tdz.url), JSON.stringify({ hook_event_name: "Notification", message: type, notification_type: `quota_auto_resume_${type}` })));
  assert.deepEqual(tdz.received.map((r) => [(r.body as { kind: string }).kind, (r.body as { message: string }).message]), [["limit", said], ["turn-done", "overloaded"], ["clear", ""], ["turn-done", "stale"], ["turn-done", "disabled"]]);
});

test("codex's notify payload as the last argument: turn-done with the last message, shortened", async (t) => {
  const tdz = await listener(t);
  const payload = JSON.stringify({ type: "agent-turn-complete", "thread-id": "t", "input-messages": ["hi"], "last-assistant-message": "All done.\n\n" + "x".repeat(400) });
  quiet(await run(["turn-done", payload], session(tdz.url)));
  quiet(await run([payload], session(tdz.url)));
  for (const { body } of tdz.received) {
    const { kind, message } = body as { kind: string; message: string };
    assert.equal(kind, "turn-done");
    assert.match(message, /^All done\. x+…$/);
    assert.equal(message.length, 200);
  }
});

test("never fails: no server, a refusing server, a server that does not answer, no session", async (t) => {
  quiet(await run(["needs-input", "hello"], session("http://127.0.0.1:9"))); // nothing listens there
  quiet(await run(["needs-input"], session("not a url")));
  quiet(await run(["needs-input"], {})); // not inside a TDZ session
  quiet(await run(["bogus-kind"], session("http://127.0.0.1:9")));
  const refusing = await listener(t, 403);
  quiet(await run(["turn-done"], session(refusing.url)));
  assert.equal(refusing.received.length, 1);
  const silent = await listener(t, "never");
  const hung = await run(["turn-done"], session(silent.url));
  quiet(hung);
  assert.ok(hung.ms >= 1500 && hung.ms < 4000, `gave up after about two seconds (${hung.ms} ms)`);
});

test("a stdin that stays open and silent does not hold it up", async (t) => {
  const tdz = await listener(t);
  const result = await run(["needs-input", "by hand"], session(tdz.url), "open");
  quiet(result);
  assert.ok(result.ms < 1500, `${result.ms} ms`);
  assert.deepEqual((tdz.received[0]!.body as { kind: string; message: string }).message, "by hand");
});

test("TDZ_SIGNAL_DEBUG says what happened, on stderr", async (t) => {
  const tdz = await listener(t, 403);
  const result = await run(["needs-input", "hello"], { ...session(tdz.url), TDZ_SIGNAL_DEBUG: "1" });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /needs-input "hello"/);
  assert.match(result.stderr, /answered 403/);
  assert.ok(!result.stderr.includes("s3cret"), "the token is not printed");
});

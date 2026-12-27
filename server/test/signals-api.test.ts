// "The agent needs you" through the server's own doors — POST /api/signal, the terminal socket,
// /ws/events, the settings, Web Push — with an in-memory host. Plus the MCP listing over the API.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createECDH, randomBytes } from "node:crypto";
import type { Attention, McpServer, Session } from "../../shared/api.ts";
import { buildExampleHome, createFakeHosts, openEvents, openTerm, startTestServer, until } from "./helpers.ts";
import type { FakeHosts, TestServer } from "./helpers.ts";

const SETTLE_MS = 60;

let hosts: FakeHosts;
let server: TestServer;
let root: string;
/** Requests that reached the stand-in push service, by path. */
const pushed: string[] = [];
let pushOrigin: string;
let closePushService: () => void;

const fakeOf = (id: string) => hosts.sessions.get(join(server.dataDir, "sessions", id))!;
const tokenOf = (id: string) => fakeOf(id).meta.env.TDZ_SIGNAL_TOKEN!;
const attentionOf = async (id: string): Promise<Attention | null> => (await server.api("GET", `/sessions/${id}`)).body.attention;
const signal = (id: string, kind: string, message?: string, token = tokenOf(id)) => server.api("POST", "/signal", { sessionId: id, token, kind, message });
const start = async (command = "claude"): Promise<Session> => (await server.api("POST", "/sessions", { command, cwd: root })).body;
/** The host reports what it sees on the screen. */
function screen(id: string, asking: boolean) {
  const fake = fakeOf(id);
  fake.state = { ...fake.state, asking };
  for (const link of [...fake.links]) link.state();
}

before(async () => {
  const service = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      pushed.push(req.url ?? "");
      res.writeHead(201).end();
    });
  });
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  pushOrigin = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  closePushService = () => {
    service.closeAllConnections();
    service.close();
  };
  hosts = createFakeHosts();
  // pushAllowPrivate: the stand-in push service is on this machine, over plain http
  server = await startTestServer({ host: hosts.api, signals: { settleMs: SETTLE_MS, minGapMs: 200 }, config: { TDZ_PUSH_ALLOW_PRIVATE: "1" } });
  root = buildExampleHome(server.home);
  assert.equal((await server.api("POST", "/agent-roots", { path: root })).status, 201);
});
after(async () => {
  await server.destroy();
  closePushService();
});

test("settings: hooks and notify have their defaults and change switch by switch", async () => {
  const settings = (await server.api("GET", "/settings")).body;
  assert.deepEqual(settings.hooks, { claude: true, codex: true, opencode: true });
  assert.deepEqual(settings.notify, { needsInput: true, turnDone: false, exited: false });
  const changed = (await server.api("PATCH", "/settings", { notify: { turnDone: true }, hooks: { codex: false } })).body;
  assert.deepEqual([changed.notify, changed.hooks], [{ needsInput: true, turnDone: true, exited: false }, { claude: true, codex: false, opencode: true }]);
  assert.equal((await server.api("PATCH", "/settings", { notify: { loud: true } })).status, 400);
  await server.api("PATCH", "/settings", { notify: { turnDone: false }, hooks: { codex: true } });
});

test("every session is given the means to signal; hooks follow the setting", async () => {
  const claude = await start("claude -c");
  const { env, args } = fakeOf(claude.id).meta;
  assert.deepEqual([env.TDZ_URL, env.TDZ_SESSION_ID], [server.origin, claude.id]);
  assert.equal(env.TDZ_SIGNAL, join(server.dataDir, "bin", "tdz-signal"), "one program, written into the data folder at start");
  assert.equal(statSync(env.TDZ_SIGNAL!).mode & 0o777, 0o700);
  assert.ok(env.TDZ_SIGNAL_TOKEN!.length >= 20);
  const settingsFile = join(server.dataDir, "sessions", claude.id, "claude-settings.json");
  assert.ok(args.at(-1)!.includes(` --settings ${settingsFile} -c`), args.at(-1));
  assert.ok(!claude.command.includes("--settings"), "the session shows the command as the person knows it");
  assert.ok(!JSON.stringify(claude).includes(env.TDZ_SIGNAL_TOKEN!), "the secret is not part of the session's public face");

  await server.api("PATCH", "/settings", { hooks: { claude: false } });
  const plain = await start("claude -c");
  assert.ok(!fakeOf(plain.id).meta.args.at(-1)!.includes("--settings"));
  assert.ok(fakeOf(plain.id).meta.env.TDZ_SIGNAL_TOKEN, "signalling by hand still works");
  await server.api("PATCH", "/settings", { hooks: { claude: true } });

  const codex = await start("codex");
  assert.ok(fakeOf(codex.id).meta.args.at(-1)!.includes(` -c 'notify=["${env.TDZ_SIGNAL}","turn-done"]'`));
  const shell = (await server.api("POST", "/sessions", { profileId: "shell", cwd: root })).body as Session;
  assert.equal(fakeOf(shell.id).meta.env.TDZ_SESSION_ID, shell.id);
});

test("POST /api/signal: the session's own token, or 403", async () => {
  const a = await start();
  const b = await start();
  assert.equal((await signal(a.id, "needs-input", "hello", tokenOf(b.id))).status, 403, "one session cannot speak for another");
  assert.equal((await signal(a.id, "needs-input", "hello", "")).status, 403);
  assert.equal((await signal("zzzzzzzzzz", "needs-input", "hello", tokenOf(a.id))).status, 403);
  assert.equal((await signal(a.id, "sing")).status, 400);
  const huge = await signal(a.id, "needs-input", "x".repeat(20_000));
  assert.deepEqual([huge.status, huge.body.reason], [413, "request body too large"], "a signal is a few words");
  assert.equal(await attentionOf(a.id), null);
  const outside = await fetch(`${server.origin}/api/signal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: a.id, token: tokenOf(a.id), kind: "needs-input" }) });
  assert.equal(outside.status, 403, "not without X-TDZ");

  const ok = await signal(a.id, "needs-input", "  Claude needs your\npermission to use Bash ");
  assert.deepEqual([ok.status, ok.body], [204, null]);
  const attention = (await attentionOf(a.id))!;
  assert.deepEqual({ ...attention, at: "" }, { kind: "needs-input", source: "hook", at: "", message: "Claude needs your permission to use Bash" });
  assert.ok(Math.abs(Date.parse(attention.at) - Date.now()) < 5000);
  assert.equal(await attentionOf(b.id), null);

  // It ends with the session, and an ended session takes no more signals.
  fakeOf(a.id).exit(0);
  await until(async () => (await server.api("GET", `/sessions/${a.id}`)).body.status === "exited", "the exit");
  assert.equal(await attentionOf(a.id), null);
  assert.equal((await signal(a.id, "needs-input")).status, 403);
});

test("attention goes out on /ws/events at once, and typing into the session clears it", async () => {
  const session = await start();
  const events = await openEvents(server);
  const seen = () => events.lists.map((list) => list.find((s) => s.id === session.id)?.attention ?? null);
  await signal(session.id, "turn-done", "All done.");
  await until(() => seen().at(-1)?.kind === "turn-done", "turn-done on the events socket", 1000);

  const term = await openTerm(server, session.id);
  await term.waitFor("snapshot");
  term.type("\x1b[I"); // the browser's terminal reporting focus: not the person
  await delay(100);
  assert.equal((await attentionOf(session.id))?.kind, "turn-done");
  term.type("next\r");
  await until(() => seen().at(-1) === null, "cleared on the events socket", 1000);
  assert.equal(fakeOf(session.id).input, "\x1b[Inext\r", "and the keys reached the session");

  // The screen: the host sees a question, then sees it gone.
  screen(session.id, true);
  await until(() => seen().at(-1)?.source === "screen", "needs-input from the screen", 1000);
  assert.deepEqual([seen().at(-1)?.kind, seen().at(-1)?.message], ["needs-input", ""]);
  screen(session.id, false);
  await until(() => seen().at(-1) === null, "cleared when the wording is gone", 1000);
  await term.close();
  await events.close();
});

test("Web Push: devices subscribe, attention that stands is pushed to them, Settings.notify decides", async () => {
  const info = (await server.api("GET", "/push")).body;
  assert.equal(Buffer.from(info.publicKey, "base64url").length, 65);
  assert.deepEqual(info.devices, []);
  assert.equal((await server.api("POST", "/push/test", {})).status, 409);

  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const subscription = { endpoint: `${pushOrigin}/device-1`, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
  const made = await fetch(`${server.origin}/api/push/subscriptions`, {
    method: "POST",
    headers: { "x-tdz": "1", "content-type": "application/json", "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1" },
    body: JSON.stringify({ subscription }),
  });
  assert.equal(made.status, 201);
  const device = (await made.json()) as { id: string; label: string };
  assert.equal(device.label, "iPhone · Safari");
  assert.equal((await server.api("POST", "/push/subscriptions", { subscription: { endpoint: "https://x.example/y" } })).status, 400);
  assert.ok(!JSON.stringify((await server.api("GET", "/push")).body).includes(subscription.keys.auth), "a device's keys are never handed back");

  assert.equal((await server.api("POST", "/push/test", { id: device.id })).status, 204);
  assert.deepEqual(pushed, ["/device-1"]);
  assert.ok((await server.api("GET", "/push")).body.devices[0].lastOkAt);

  // needs-input is on by default, turn-done is not
  const session = await start();
  await signal(session.id, "turn-done", "Done.");
  await delay(SETTLE_MS * 3);
  assert.equal(pushed.length, 1, "turn-done is not told by default");
  await signal(session.id, "needs-input", "Claude needs your permission to use Edit");
  await until(() => pushed.length === 2, "the needs-input push", 2000);
  // exits are told when asked for
  await server.api("PATCH", "/settings", { notify: { exited: true, needsInput: false } });
  const other = await start();
  await signal(other.id, "needs-input");
  await delay(SETTLE_MS * 3);
  assert.equal(pushed.length, 2);
  fakeOf(other.id).exit(3);
  await until(() => pushed.length === 3, "the exit push", 2000);
  await server.api("PATCH", "/settings", { notify: { exited: false, needsInput: true } });

  assert.equal((await server.api("DELETE", `/push/subscriptions/${device.id}`)).status, 204);
  assert.equal((await server.api("DELETE", `/push/subscriptions/${device.id}`)).status, 404);
  assert.deepEqual((await server.api("GET", "/push")).body.devices, []);
});

test("MCP servers over the API: the list on its own, in the agent's detail, and counted in the listing", async () => {
  const neon = join(root, "neon");
  const secret = "S3CR3T";
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "--token", secret] }, shared: { type: "http", url: `https://mcp.example.com/mcp?key=${secret}` } } }));
  writeFileSync(join(server.home, ".claude.json"), JSON.stringify({ oauthAccount: { accessToken: secret }, mcpServers: { shared: { command: "shared-user" } }, projects: { [neon]: { mcpServers: { mine: { command: "mine", env: { MINE_KEY: secret } } } } } }));
  mkdirSync(join(server.home, ".codex"), { recursive: true });
  writeFileSync(join(server.home, ".codex", "config.toml"), `[mcp_servers.context7]\ncommand = "npx"\nargs = ["context7", "--api-key", "${secret}"]\n`);
  writeFileSync(join(neon, "opencode.json"), "{ nope");

  const listed = await server.api("GET", `/agents/mcp?path=${encodeURIComponent(neon)}`);
  assert.equal(listed.status, 200);
  const servers: McpServer[] = listed.body;
  assert.deepEqual(servers.map((s) => [s.cli, s.name, s.scope, s.transport, s.enabled]), [
    ["claude", "mine", "local", "stdio", true],
    ["claude", "filesystem", "project", "stdio", true],
    ["claude", "shared", "project", "http", true],
    ["claude", "shared", "user", "stdio", true],
    ["codex", "context7", "user", "stdio", true],
    ["opencode", "(unreadable)", "project", "unknown", false],
  ]);
  assert.equal(servers[0]!.secretNames[0], "MINE_KEY");
  assert.equal(servers[5]!.summary, "~/agents/neon/opencode.json is not valid JSON (line 1)");
  const detail = (await server.api("GET", `/agents/detail?path=${encodeURIComponent(neon)}`)).body;
  assert.deepEqual(detail.mcp, servers);
  const agents = (await server.api("GET", "/agents")).body.agents as { relPath: string; mcpCount: number; kind: string }[];
  // no launch command chosen yet (kind "custom"): every enabled name once — mine, filesystem, shared, context7
  assert.deepEqual(agents.filter((a) => ["", "neon"].includes(a.relPath)).map((a) => [a.relPath, a.kind, a.mcpCount]), [["", "custom", 3], ["neon", "custom", 4]]);
  await server.api("PATCH", "/agents/meta", { path: neon, profileId: "codex" });
  assert.equal((await server.api("GET", `/agents/detail?path=${encodeURIComponent(neon)}`)).body.mcpCount, 1);
  await server.api("PATCH", "/agents/meta", { path: neon, profileId: null });
  for (const body of [listed.body, detail, agents]) assert.ok(!JSON.stringify(body).includes(secret));

  // A file that breaks the parser (120 KB of nesting) costs its own entry — the agents list and the other agents stay.
  writeFileSync(join(root, "ramen", ".mcp.json"), '{"a":['.repeat(20000));
  const withOdd = await server.api("GET", "/agents");
  assert.equal(withOdd.status, 200);
  assert.equal(withOdd.body.agents.find((a: { relPath: string }) => a.relPath === "neon").mcpCount, 4);
  const ramen = (await server.api("GET", `/agents/mcp?path=${encodeURIComponent(join(root, "ramen"))}`)).body as McpServer[];
  assert.deepEqual(ramen.map((s) => [s.name, s.summary])[0], ["(unreadable)", "~/agents/ramen/.mcp.json is not valid JSON"]);

  assert.equal((await server.api("GET", "/agents/mcp")).status, 400);
  assert.equal((await server.api("GET", `/agents/mcp?path=${encodeURIComponent(server.home)}`)).status, 400, "only folders at or below an agent root");
  assert.equal((await server.api("GET", `/agents/mcp?path=${encodeURIComponent(join(root, "nope"))}`)).status, 404);
});

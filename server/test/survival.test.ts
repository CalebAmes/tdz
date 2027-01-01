// The point of the session hosts: the server can die — even without warning — and the sessions go on.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { isAlive, readState } from "../../host/src/client.ts";
import type { Session } from "../../shared/api.ts";
import { repoRoot } from "../src/config.ts";
import { killHosts, openTerm, tempDir, until } from "./helpers.ts";

const dataDir = tempDir();
const children: ChildProcess[] = [];

after(async () => {
  for (const child of children) child.kill("SIGKILL");
  await killHosts(dataDir);
  rmSync(dataDir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Runs the real server (main.ts) as its own process and waits until it listens. */
async function startServerProcess(port: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, [join(repoRoot, "server", "src", "main.ts")], {
    cwd: repoRoot,
    env: {
      ...process.env, TDZ_PORT: String(port), TDZ_HOST: "127.0.0.1", TDZ_DATA_DIR: dataDir, TDZ_FAKE_AGENTS: "1", TDZ_TMUX: join(dataDir, "no-tmux"),
      SHELL: "/bin/sh", FAKE_AGENT_SPEED: "0", FAKE_AGENT_HOME: join(dataDir, "fake-agent"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  await until(() => {
    if (child.exitCode !== null) throw new Error(`the server exited early:\n${log}`);
    return log.includes("listening on");
  }, "the server to listen", 15_000);
  return child;
}

const gone = (child: ChildProcess) => new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve(null) : child.once("exit", resolve)));

test("sessions survive a server that is killed, and are picked up by the next one", async () => {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${origin}/api${path}`, { method, headers: { "x-tdz": "1", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as any };
  };
  const project = join(dataDir, "project");
  mkdirSync(project);

  // first life: two sessions, something memorable on the screen of the first
  const first = await startServerProcess(port);
  const keeper: Session = (await api("POST", "/sessions", { command: "claude --dangerously-skip-permissions", cwd: project })).body;
  const victim: Session = (await api("POST", "/sessions", { profileId: "codex", cwd: project })).body;
  const graceful: Session = (await api("POST", "/sessions", { profileId: "opencode", cwd: project })).body;
  const before = await openTerm({ origin }, keeper.id);
  const initial = await before.waitFor("snapshot");
  await until(() => (initial.data + before.output()).includes("for shortcuts"), "the agent's prompt");
  before.type("remember the neon rain\r");
  await before.waitForOutput("remember the neon rain");
  const keeperHost = readState(join(dataDir, "sessions", keeper.id))!;
  const victimHost = readState(join(dataDir, "sessions", victim.id))!;

  // the server dies without a chance to clean up
  first.kill("SIGKILL");
  await gone(first);
  await before.closed;
  assert.ok(isAlive(keeperHost.hostPid), "the session host outlives the server");
  assert.ok(isAlive(keeperHost.childPid!), "and so does the agent");
  // while nobody is watching, one host is killed too
  process.kill(victimHost.hostPid, "SIGKILL");
  await until(() => !isAlive(victimHost.hostPid), "the victim host to be gone");

  // second life, same data directory
  const second = await startServerProcess(port);
  const sessions: Session[] = (await api("GET", "/sessions")).body;
  assert.deepEqual(
    sessions.map((s) => [s.id, s.status]).sort(),
    [[keeper.id, "running"], [victim.id, "lost"], [graceful.id, "running"]].sort(),
  );
  const lost = sessions.find((s) => s.id === victim.id)!;
  assert.ok(lost.exitedAt);

  // the survivor is attachable, shows what was on screen before, and still works
  const afterwards = await openTerm({ origin }, keeper.id);
  const snapshot = await afterwards.waitFor("snapshot");
  assert.match(snapshot.data, /remember the neon rain/);
  afterwards.type("still here\r");
  await afterwards.waitForOutput("still here");

  // a graceful shutdown does not stop sessions either
  second.kill("SIGTERM");
  await gone(second);
  await afterwards.closed;
  assert.ok(isAlive(keeperHost.hostPid));
  assert.ok(isAlive(readState(join(dataDir, "sessions", graceful.id))!.hostPid));

  // third life: stop them properly
  await startServerProcess(port);
  for (const id of [keeper.id, graceful.id]) assert.equal((await api("POST", `/sessions/${id}/kill`)).status, 200);
  await until(async () => ((await api("GET", "/sessions")).body as Session[]).every((s) => s.status !== "running"), "all sessions to end");
  await until(() => !isAlive(keeperHost.hostPid), "the host to be gone");
  for (const id of [keeper.id, victim.id, graceful.id]) assert.equal((await api("DELETE", `/sessions/${id}`)).status, 204);
});

// The real server (main.ts) keeps its own files private with umask 077 — and gives what belongs
// to the person the umask it was started with: the commands in sessions (also inside tmux) and the
// worktrees made for them.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Session } from "../../shared/api.ts";
import { repoRoot } from "../src/config.ts";
import { locateTmux } from "../src/tmux/locate.ts";
import { killHosts, tempDir, until } from "./helpers.ts";

const tmux = await locateTmux({ configured: null, env: process.env });
const dataDir = tempDir();
const work = tempDir();
let child: ChildProcess;
let origin: string;
const mode = (path: string) => statSync(path).mode & 0o777;

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${origin}/api${path}`, { method, headers: { "x-tdz": "1", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  // Started the way a person with umask 027 would start it: an unusual value, so the test cannot pass by accident.
  child = spawn("/bin/sh", ["-c", 'umask 027 && exec "$@"', "sh", process.execPath, join(repoRoot, "server", "src", "main.ts")], {
    cwd: repoRoot,
    env: {
      ...process.env, TMUX: undefined, TDZ_PORT: String(port), TDZ_HOST: "127.0.0.1", TDZ_DATA_DIR: dataDir, SHELL: "/bin/sh",
      ...(tmux.path === null ? {} : { TDZ_TMUX: tmux.path, TMUX_TMPDIR: work }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout!.on("data", (chunk) => (log += chunk));
  child.stderr!.on("data", (chunk) => (log += chunk));
  await until(() => {
    if (child.exitCode !== null) throw new Error(`the server exited early:\n${log}`);
    return log.includes("listening on");
  }, "the server to listen", 15_000);
  await api("PATCH", "/settings", { tmux: false });
});
after(async () => {
  if (tmux.path !== null) spawnSync(tmux.path, ["kill-server"], { env: { ...process.env, TMUX: undefined, TMUX_TMPDIR: work } });
  child.kill("SIGKILL");
  await killHosts(dataDir);
  for (const dir of [dataDir, work]) rmSync(dir, { recursive: true, force: true });
});

/** Runs `umask > umask.txt; touch made.txt; mkdir made.d` as a session in a fresh folder and returns that folder and the session's own. */
async function runSession(name: string): Promise<{ folder: string; sessionDir: string; session: Session }> {
  const folder = join(work, name);
  mkdirSync(folder);
  const res = await api("POST", "/sessions", { command: "umask > umask.txt; touch made.txt; mkdir made.d", cwd: folder });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await until(async () => (await api("GET", `/sessions/${res.body.id}`)).body.status === "exited", "the session to end", 15_000);
  return { folder, sessionDir: join(dataDir, "sessions", res.body.id), session: (await api("GET", `/sessions/${res.body.id}`)).body };
}

function assertPersonsFiles(folder: string) {
  assert.equal(readFileSync(join(folder, "umask.txt"), "utf8").trim(), "0027");
  assert.deepEqual([mode(join(folder, "made.txt")), mode(join(folder, "made.d"))], [0o640, 0o750]);
}
function assertPrivate(dir: string) {
  assert.equal(mode(dir), 0o700, dir);
  for (const name of readdirSync(dir)) assert.equal(mode(join(dir, name)) & 0o077, 0, `${name} is ${mode(join(dir, name)).toString(8)}`);
}

test("a session's command has the umask the server was started with; the server's own files are private", async () => {
  const { folder, sessionDir, session } = await runSession("plain");
  assert.equal(session.exitCode, 0);
  assertPersonsFiles(folder);
  assertPrivate(sessionDir);
  for (const name of ["meta.json", "state.json", "final.json", "output.log", "host.log"]) assert.ok(existsSync(join(sessionDir, name)), name);
  // the server itself runs with 077: its database and folders are for this account only
  assertPrivate(dataDir);
  assert.equal(mode(join(dataDir, "tdz.db")), 0o600);
});

test("the same inside tmux: the pane has the person's umask, the run script and the exit status are private", { skip: tmux.path === null && "tmux is not installed" }, async () => {
  assert.equal((await api("PATCH", "/settings", { tmux: true })).body.tmux, true);
  const { folder, sessionDir, session } = await runSession("in-tmux");
  assert.equal((await api("PATCH", "/settings", { tmux: false })).body.tmux, false);
  assert.deepEqual([session.tmux?.role, session.exitCode], ["launch", 0]);
  assertPersonsFiles(folder);
  assertPrivate(sessionDir);
  assert.deepEqual([mode(join(sessionDir, "tmux-run.sh")), mode(join(sessionDir, "tmux-exit"))], [0o600, 0o600]);
});

test("a worktree made for the person has the modes their own git would give it", async () => {
  const repo = join(work, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# x\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  const made = await api("POST", "/git/worktrees", { dir: repo, branch: "fix" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual([mode(made.body.path), mode(join(made.body.path, "README.md"))], [0o750, 0o640]);
});

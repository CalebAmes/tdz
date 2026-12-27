// Sessions in worktrees through the API, with real git, the real session host and the fake agents.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentSummary, Session, Worktree } from "../../shared/api.ts";
import { buildExampleHome, openTerm, startTestServer, until } from "./helpers.ts";
import type { TestServer } from "./helpers.ts";

let server: TestServer;
let agents: string;
let repo: string;
const q = encodeURIComponent;

before(async () => {
  server = await startTestServer();
  agents = buildExampleHome(server.home);
  assert.equal((await server.api("POST", "/agent-roots", { path: agents })).status, 201);
  repo = join(server.home, "projects", "night market");
  mkdirSync(join(repo, "packages", "web"), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "packages", "web", "index.js"), "1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
});
after(() => server.destroy());

const worktrees = async (): Promise<Worktree[]> => (await server.api("GET", `/git/worktrees?dir=${q(repo)}`)).body;
const ended = (id: string) => until(async () => (await server.api("GET", `/sessions/${id}`)).body.status !== "running", "the session to end", 15_000);

test("the git endpoints answer for a folder: facts, worktrees, branches; bad requests are 400", async () => {
  const info = await server.api("GET", `/git/info?dir=${q(join(repo, "packages"))}`);
  assert.deepEqual([info.status, info.body.root, info.body.mainRoot, info.body.repoName, info.body.branch, info.body.worktree, info.body.dirty], [200, repo, repo, "night market", "main", false, false]);
  assert.deepEqual((await server.api("GET", `/git/info?dir=${q(server.home)}`)).body, null);
  assert.deepEqual((await worktrees()).map((w) => [w.path, w.main, w.branch]), [[repo, true, "main"]]);
  assert.deepEqual((await server.api("GET", `/git/branches?dir=${q(repo)}`)).body, { current: "main", branches: ["main"] });
  for (const path of ["/git/info", "/git/worktrees", "/git/branches", "/git/info?dir=relative", `/git/info?dir=${q(join(repo, "nope"))}`, `/git/worktrees?dir=${q(server.home)}`, `/git/info?dir=${q(repo)}&dir=x`]) {
    assert.equal((await server.api("GET", path)).status, 400, path);
  }
  assert.equal((await server.api("DELETE", `/git/worktrees?path=${q(repo)}&force=yes`)).status, 400);
  assert.equal((await server.api("POST", "/git/worktrees", [])).status, 400);
});

test("a plain session in a new worktree: the fake claude runs in the same sub-folder of the new checkout; the worktree counts it and cannot be removed under it", async () => {
  const res = await server.api("POST", "/sessions", { profileId: "claude", cwd: join(repo, "packages", "web"), worktree: { branch: "agent/one" }, cols: 120, rows: 30 });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const session: Session = res.body;
  const worktree = join(server.home, "projects", "night market.worktrees", "agent-one");
  assert.deepEqual([session.cwd, session.git, session.name], [join(worktree, "packages", "web"), { branch: "agent/one", dirty: false, worktree: true }, "claude · web"]);
  const term = await openTerm(server, session.id);
  const first = await term.waitFor("snapshot");
  await until(() => /cwd: .*night market\.worktrees\/agent-one\/packages\/web/.test(first.data + term.output()), "the fake claude's banner to show the worktree folder");
  await term.close();

  assert.deepEqual((await worktrees()).map((w) => [w.branch, w.main, w.liveSessions]), [["main", true, 0], ["agent/one", false, 1]]);
  const inUse = await server.api("DELETE", `/git/worktrees?path=${q(worktree)}`);
  assert.deepEqual([inUse.status, inUse.body.reason], [409, "a session is still running in it"]);
  // the folder it started in and the one it was asked from are both remembered
  const locations: { path: string }[] = (await server.api("GET", "/locations")).body;
  assert.deepEqual(locations.map((l) => l.path).sort(), [join(worktree, "packages", "web"), join(repo, "packages", "web")].sort());

  assert.equal((await server.api("POST", `/sessions/${session.id}/kill`)).status, 200);
  await ended(session.id);
  // RESTART: in the worktree again, which is not made a second time
  const again = await server.api("POST", `/sessions/${session.id}/restart`);
  assert.deepEqual([again.status, again.body.cwd, again.body.git], [201, session.cwd, session.git]);
  assert.equal((await worktrees()).length, 2);
  assert.equal((await server.api("POST", `/sessions/${again.body.id}/kill`)).status, 200);
  await ended(again.body.id);

  // uncommitted work keeps the worktree — the answer names it; force removes it; the branch stays
  writeFileSync(join(worktree, "notes.txt"), "x\n");
  const dirty = await server.api("DELETE", `/git/worktrees?path=${q(worktree)}&force=0`);
  assert.deepEqual([dirty.status, dirty.body.reason], [409, "it has uncommitted changes or untracked files: notes.txt"]);
  assert.equal((await server.api("DELETE", `/git/worktrees?path=${q(worktree)}&force=1`)).status, 204);
  assert.ok(!existsSync(worktree));
  assert.deepEqual((await server.api("GET", `/git/branches?dir=${q(repo)}`)).body.branches.sort(), ["agent/one", "main"]);
});

test("a worktree that cannot be made: the reason comes back and no session is started", async () => {
  const count = (await server.api("GET", "/sessions")).body.length;
  for (const [branch, status] of [["main", 409], ["main/sub", 409], ["-x", 400], ["a..b", 400], ["a b", 400], ["w#(touch${IFS}PWNED)", 400]] as const) {
    const res = await server.api("POST", "/sessions", { profileId: "claude", cwd: repo, worktree: { branch } });
    assert.equal(res.status, status, branch);
    assert.ok(res.body.reason, branch);
  }
  const outside = await server.api("POST", "/sessions", { profileId: "claude", cwd: server.home, worktree: { branch: "x" } });
  assert.deepEqual([outside.status, /not inside a git repository/.test(outside.body.reason)], [400, true]);
  assert.equal((await server.api("GET", "/sessions")).body.length, count);
  assert.equal((await worktrees()).length, 1);
});

test("an agent session with a project and a worktree: it runs in the agent's folder and is told where to work — {project} and TDZ_PROJECT", async () => {
  const neon = join(agents, "neon");
  const command = 'echo "told:{project}"; echo bare:{project}; echo "env:$TDZ_PROJECT"; echo "here:$PWD"; sleep 60';
  const needs = await server.api("POST", "/agents/sessions", { path: neon, command });
  assert.deepEqual([needs.status, /needs a project folder/.test(needs.body.reason)], [400, true]);

  const res = await server.api("POST", "/agents/sessions", { path: neon, command, project: repo, worktree: { branch: "neon/prices" }, cols: 160, rows: 30 });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const session: Session = res.body;
  const worktree = join(server.home, "projects", "night market.worktrees", "neon-prices");
  assert.deepEqual([session.cwd, session.agentPath, session.git], [neon, neon, { branch: "neon/prices", dirty: false, worktree: true }]);
  // what the session shows names the project by its variable; the folder itself is in Session.project
  assert.deepEqual([session.command, session.project], ['echo "told:$TDZ_PROJECT"; echo bare:"$TDZ_PROJECT"; echo "env:$TDZ_PROJECT"; echo "here:$PWD"; sleep 60', worktree]);
  const term = await openTerm(server, session.id);
  const first = await term.waitFor("snapshot");
  const screen = () => first.data + term.output();
  await until(() => screen().includes(`here:${neon}`), "the command's output");
  for (const line of [`told:${worktree}`, `bare:${worktree}`, `env:${worktree}`]) assert.ok(screen().includes(line), `${line} in ${screen()}`);
  await term.close();

  // the worktree knows a session works in it although the session's folder is elsewhere; the project (not the worktree) is remembered for the agent
  assert.deepEqual((await worktrees()).map((w) => [w.branch, w.liveSessions]), [["main", 0], ["neon/prices", 1]]);
  const listed = async (): Promise<AgentSummary> => (await server.api("GET", "/agents")).body.agents.find((a: AgentSummary) => a.relPath === "neon");
  assert.equal((await listed()).project, repo);
  assert.equal((await server.api("PATCH", "/agents/meta", { path: neon, project: null })).body.project, null);
  assert.equal((await server.api("PATCH", "/agents/meta", { path: neon, project: join(repo, "nope") })).status, 400);
  assert.equal((await server.api("PATCH", "/agents/meta", { path: neon, project: repo })).body.project, repo);

  assert.equal((await server.api("POST", `/sessions/${session.id}/kill`)).status, 200);
  await ended(session.id);
  const again = await server.api("POST", `/sessions/${session.id}/restart`);
  assert.deepEqual([again.status, again.body.cwd, again.body.command, again.body.project], [201, neon, session.command, worktree]);
  assert.equal((await worktrees()).length, 2);
  assert.equal((await server.api("POST", `/sessions/${again.body.id}/kill`)).status, 200);
  await ended(again.body.id);
});

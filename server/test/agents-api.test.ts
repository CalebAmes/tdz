// Agents in place over the API: roots, the listing, the cascade, metadata, creating an agent, and sessions from agent folders (in-memory host).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_CONTEXT_SETTINGS } from "../../shared/api.ts";
import type { AgentDetail, AgentSummary, ContextLevel } from "../../shared/api.ts";
import { repoRoot } from "../src/config.ts";
import { buildExampleHome, createFakeHosts, startTestServer, tempDir, until } from "./helpers.ts";
import type { FakeHosts, TestServer } from "./helpers.ts";

let hosts: FakeHosts;
let server: TestServer;
let home: string;
let root: string;
let rootId: string;

const q = encodeURIComponent;
const file = (path: string, content = "# x\n") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const detail = async (path: string): Promise<AgentDetail> => {
  const res = await server.api("GET", `/agents/detail?path=${q(path)}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const agents = async (): Promise<AgentSummary[]> => (await server.api("GET", "/agents")).body.agents;
/** A level as one line: "kind dir | names of each doc | skills with their via". */
const brief = (level: ContextLevel) =>
  [level.kind + (level.cli ? ":" + level.cli : ""), level.dir.replace(home, "~"), level.instructions.map((doc) => doc.names.join("+")).join(","), level.skills.map((skill) => `${skill.name}(${skill.via.join("+")})`).join(","), level.kb ? "kb" : ""].join(" | ");

before(async () => {
  hosts = createFakeHosts();
  server = await startTestServer({ host: hosts.api });
  home = server.home;
  root = buildExampleHome(home);
});
after(() => server.destroy());

test("context settings: the defaults, a validated change, and refusals that name the field", async () => {
  assert.deepEqual((await server.api("GET", "/context/settings")).body, DEFAULT_CONTEXT_SETTINGS);
  const changed = {
    ...DEFAULT_CONTEXT_SETTINGS,
    instructionNames: ["AGENTS.md", "CLAUDE.md", "GEMINI.md"],
    skillDirs: ["skills", ".claude/skills", ".agents/skills", "team-skills", "tools/skill"],
    kbDirs: ["kb", "docs/"],
    scanDepth: 4,
    clis: { ...DEFAULT_CONTEXT_SETTINGS.clis, codex: { instructions: join(home, ".codex", "AGENTS.md"), skills: "~/dotfiles/codex-skills" } }, // absolute is fine; so is a skills folder kept elsewhere in ~
  };
  const saved = await server.api("PUT", "/context/settings", changed);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.kbDirs, ["kb", "docs"]);
  assert.deepEqual((await server.api("GET", "/context/settings")).body, { ...changed, kbDirs: ["kb", "docs"] });

  file(join(home, ".ssh", "id_rsa"), "PRIVATE KEY\n");
  symlinkSync(join(home, ".ssh"), join(home, "innocent")); // a harmless-looking name for the folder with the keys
  file(join(home, ".config", "gh", "hosts.yml"), "oauth_token: gho_SECRET\n");
  mkdirSync(join(home, "looks-fine"));
  symlinkSync(join(home, ".config", "gh"), join(home, "looks-fine", "skills"));
  const withClis = (cli: "claude" | "codex" | "opencode", paths: { instructions?: string; skills?: string }) => ({ ...changed, clis: { ...changed.clis, [cli]: { ...changed.clis[cli], ...paths } } });
  const bad: [string, unknown][] = [
    // names: only what can be an instruction file, a skills folder, a knowledge-base folder
    ["instructionNames", { ...changed, instructionNames: [] }],
    ["instructionNames", { ...changed, instructionNames: ["../AGENTS.md"] }],
    ["instructionNames", { ...changed, instructionNames: ["AGENTS.md", "agents.md"] }],
    ["instructionNames", { ...changed, instructionNames: ["a/b.md"] }],
    ["instructionNames", { ...changed, instructionNames: ["AGENTS.md", ".zshrc"] }],
    ["instructionNames", { ...changed, instructionNames: ["AGENTS.md", "id_rsa"] }],
    ["instructionNames", { ...changed, instructionNames: ["AGENTS.md", ".env"] }],
    ["instructionNames", { ...changed, instructionNames: ["AGENTS.md", "config"] }],
    ["instructionNames", { ...changed, instructionNames: ["AGENTS.md", ".hidden.md"] }],
    ["skillDirs", { ...changed, skillDirs: ["/etc"] }],
    ["skillDirs", { ...changed, skillDirs: ["skills/../.."] }],
    ["skillDirs", { ...changed, skillDirs: [".git/skills"] }],
    ["skillDirs", { ...changed, skillDirs: [".ssh"] }],
    ["skillDirs", { ...changed, skillDirs: [".config"] }],
    ["skillDirs", { ...changed, skillDirs: ["Library"] }],
    ["skillDirs", { ...changed, skillDirs: [".config/opencode/skill"] }],
    ["skillDirs", { ...changed, skillDirs: [".claude/commands"] }],
    ["skillDirs", { ...changed, skillDirs: ["skills/.hidden"] }],
    ["kbDirs", { ...changed, kbDirs: ["skills"] }],
    ["kbDirs", { ...changed, kbDirs: "kb" }],
    ["kbDirs", { ...changed, kbDirs: ["kb", ".ssh"] }],
    ["kbDirs", { ...changed, kbDirs: [".aws"] }],
    ["kbDirs", { ...changed, kbDirs: ["a/b"] }],
    ["kbDirs", { ...changed, kbDirs: [".."] }],
    ["scanDepth", { ...changed, scanDepth: 9 }],
    ["scanDepth", { ...changed, scanDepth: 1.5 }],
    // the CLIs' places: judged by where they really are
    ["clis.claude.instructions", withClis("claude", { instructions: "CLAUDE.md" })],
    ["clis.claude.instructions", withClis("claude", { instructions: join(home, ".ssh", "id_rsa") })], // absolute, not a ".md"
    ["clis.claude.instructions", withClis("claude", { instructions: join(home, ".ssh", "notes.md") })], // absolute: among the keys
    ["clis.claude.instructions", withClis("claude", { instructions: "~/.aws/credentials.md" })],
    ["clis.claude.instructions", withClis("claude", { instructions: "/etc/motd.md" })],
    ["clis.claude.instructions", withClis("claude", { instructions: "~/innocent/notes.md" })], // through the link
    ["clis.claude.instructions", withClis("claude", { instructions: "~/.zshrc" })],
    ["clis.claude.instructions", withClis("claude", { instructions: "~" })],
    ["clis.codex.skills", withClis("codex", { skills: "~/.ssh/skills" })],
    ["clis.codex.skills", withClis("codex", { skills: "~/.config" })], // every other program's settings would be "skill files"
    ["clis.codex.skills", withClis("codex", { skills: "~/.config/gh" })],
    ["clis.codex.skills", withClis("codex", { skills: "~/skills" })], // directly in ~: one level is not enough
    ["clis.codex.skills", withClis("codex", { skills: "~/.claude/commands" })],
    ["clis.codex.skills", withClis("codex", { skills: "~/looks-fine/skills" })], // a link called skills that leads to ~/.config/gh
    ["clis.claude.instructions", withClis("claude", { instructions: "~/CLAUDE.md" })],
    ["clis.codex.skills", withClis("codex", { skills: home })], // the home directory itself: every file below it would be "a skill file"
    ["clis.codex.skills", withClis("codex", { skills: dirname(home) })],
    ["clis.codex.skills", withClis("codex", { skills: "~" })],
    ["clis.codex.skills", withClis("codex", { skills: "~/innocent" })],
    ["clis.codex.skills", withClis("codex", { skills: server.dataDir })],
    ["clis.codex.skills", withClis("codex", { skills: join(server.dataDir, "skills") })],
    ["clis.codex.skills", withClis("codex", { skills: "/tmp" })],
    ["clis.opencode.instructions", withClis("opencode", { instructions: "~/x/../../etc/passwd.md" })],
    ["clis.claude", { ...changed, clis: { codex: changed.clis.codex, opencode: changed.clis.opencode } }],
    ["JSON object", []],
  ];
  for (const [field, body] of bad) {
    const res = await server.api("PUT", "/context/settings", body);
    assert.equal(res.status, 400, `${field}: ${JSON.stringify(res.body)}`);
    assert.ok(res.body.reason.includes(field), `${field}: ${res.body.reason}`);
  }
  assert.equal((await server.api("GET", "/context/settings")).body.scanDepth, 4, "a refused change changes nothing");
  // and none of it came into scope meanwhile
  for (const secret of [join(home, ".ssh", "id_rsa"), join(home, ".config", "gh", "hosts.yml"), join(home, "looks-fine", "skills", "hosts.yml")]) {
    const res = await server.api("GET", `/files?path=${q(secret)}`);
    assert.equal(res.status, 400, secret);
    assert.equal(JSON.stringify(res.body).includes("SECRET"), false);
  }
  rmSync(join(home, "innocent"));
  rmSync(join(home, "looks-fine"), { recursive: true });
  rmSync(join(home, ".config"), { recursive: true });
  // A CLI path that was not touched never stands in the way of saving something else — even when
  // what it leads to has gone bad meanwhile (the scope rule simply stops using it, see scope.test.ts).
  mkdirSync(join(home, ".config"), { recursive: true });
  symlinkSync("/etc", join(home, ".config", "opencode"));
  const other = await server.api("PUT", "/context/settings", { ...changed, kbDirs: ["kb", "notes"] });
  assert.equal(other.status, 200, JSON.stringify(other.body));
  assert.equal((await server.api("GET", `/files?path=${q(join(home, ".config", "opencode", "AGENTS.md"))}`)).status, 400, "not in scope while it leads out");
  rmSync(join(home, ".config"), { recursive: true });
  assert.deepEqual((await server.api("PUT", "/context/settings", DEFAULT_CONTEXT_SETTINGS)).body, DEFAULT_CONTEXT_SETTINGS);
});

test("agent roots: registered by their real path; the refusals", async () => {
  assert.deepEqual((await server.api("GET", "/agent-roots")).body, []);
  assert.deepEqual((await server.api("GET", "/agents")).body, { roots: [], agents: [] });
  // through a link and with "~": stored as the folder really is
  symlinkSync("agents", join(home, "agents-link"));
  const added = await server.api("POST", "/agent-roots", { path: "~/agents-link", label: "  my agents  " });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.deepEqual({ ...added.body, id: "", addedAt: "" }, { id: "", path: root, display: "~/agents", label: "my agents", exists: true, addedAt: "" });
  rootId = added.body.id;

  mkdirSync(join(server.dataDir, "inside"));
  mkdirSync(join(home, ".ssh"), { recursive: true });
  symlinkSync(join(home, ".ssh"), join(home, "innocent"));
  symlinkSync("/etc", join(home, "etc-link"));
  const refusals: [number, unknown, RegExp][] = [
    [400, {}, /folder is required/],
    [400, { path: "relative/path" }, /absolute/],
    [400, { path: join(home, "nope") }, /does not exist/],
    [400, { path: join(root, "AGENTS.md") }, /not a folder/],
    [400, { path: "/" }, /whole disk/],
    [400, { path: "~" }, /home directory itself/],
    [400, { path: dirname(home) }, /home directory itself \(or a folder above it\)/],
    [400, { path: server.dataDir }, /data folder/],
    [400, { path: join(server.dataDir, "inside") }, /data folder/],
    [400, { path: "~/.ssh" }, /keys and credentials/],
    [400, { path: "~/.claude" }, /hidden folder of the home directory/],
    [400, { path: "~/innocent" }, /keys and credentials/], // a link to ~/.ssh
    [400, { path: "/etc" }, /outside the home directory/],
    [400, { path: "~/etc-link" }, /outside the home directory/],
    [400, { path: repoRoot }, /TDZ's own folder/],
    [400, { path: join(repoRoot, "server") }, /inside TDZ's own folder/],
    [400, { path: root, label: 5 }, /label/],
    [409, { path: root }, /already an agent root/],
    [409, { path: "~/agents-link" }, /already an agent root/],
    [409, { path: join(root, "neon") }, /inside the agent root/],
  ];
  for (const [status, body, reason] of refusals) {
    const res = await server.api("POST", "/agent-roots", body);
    assert.equal(res.status, status, JSON.stringify(body) + " " + JSON.stringify(res.body));
    assert.match(res.body.reason, reason);
  }
  rmSync(join(home, "innocent"));
  rmSync(join(home, "etc-link"));
  // a folder above a registered root
  const nested = join(home, "nested");
  mkdirSync(join(nested, "inner"), { recursive: true });
  const inner = await server.api("POST", "/agent-roots", { path: join(nested, "inner") });
  assert.equal(inner.status, 201);
  assert.equal(inner.body.label, "inner");
  const above = await server.api("POST", "/agent-roots", { path: nested });
  assert.equal(above.status, 409);
  assert.match(above.body.reason, /above the agent root/);

  // label: changed, cleared (back to the folder name); a missing folder shows as such; forgetting never touches files
  assert.equal((await server.api("PATCH", `/agent-roots/${inner.body.id}`, { label: "Inner\u202E ring" })).body.label, "Inner ring");
  assert.equal((await server.api("PATCH", `/agent-roots/${inner.body.id}`, { label: "" })).body.label, "inner");
  assert.equal((await server.api("PATCH", "/agent-roots/nope", { label: "x" })).status, 404);
  rmSync(join(nested, "inner"), { recursive: true });
  const listed = (await server.api("GET", "/agent-roots")).body;
  assert.deepEqual(listed.map((r: { path: string; exists: boolean }) => [r.path, r.exists]), [[root, true], [join(nested, "inner"), false]]);
  assert.deepEqual((await agents()).filter((a) => a.rootId === inner.body.id), [], "a root that is gone lists nothing");
  assert.equal((await server.api("DELETE", `/agent-roots/${inner.body.id}`)).status, 204);
  assert.equal((await server.api("DELETE", `/agent-roots/${inner.body.id}`)).status, 404);
  rmSync(nested, { recursive: true });
  rmSync(join(home, "agents-link"));
});

test("a registered root that stops being an acceptable place is ignored: nothing listed, nothing in scope, still removable", async () => {
  const moving = join(home, "moving");
  file(join(moving, "AGENTS.md"), "# moving\n");
  const added = await server.api("POST", "/agent-roots", { path: moving });
  assert.equal(added.status, 201);
  assert.equal((await server.api("GET", `/files?path=${q(join(moving, "AGENTS.md"))}`)).status, 200);
  // the folder is replaced by a link to somewhere a root may not be
  rmSync(moving, { recursive: true });
  mkdirSync(join(home, ".ssh"), { recursive: true });
  file(join(home, ".ssh", "AGENTS.md"), "not instructions\n");
  symlinkSync(join(home, ".ssh"), moving);
  assert.equal((await server.api("GET", "/agent-roots")).body.find((r: { id: string }) => r.id === added.body.id).exists, false);
  assert.deepEqual((await agents()).filter((a) => a.rootId === added.body.id), []);
  assert.equal((await server.api("GET", `/files?path=${q(join(moving, "AGENTS.md"))}`)).status, 400);
  assert.equal((await server.api("GET", `/agents/detail?path=${q(moving)}`)).status, 400);
  assert.equal((await server.api("POST", "/agents/sessions", { path: moving, profileId: "shell" })).status, 400);
  assert.equal((await server.api("DELETE", `/agent-roots/${added.body.id}`)).status, 204);
  rmSync(moving);
  rmSync(join(home, ".ssh", "AGENTS.md"));
});

test("outside the home directory only with allowOutsideHome — and then still no system folders", async (t) => {
  const outside = tempDir();
  escapes.push(outside);
  file(join(outside, "disk", "agents", "AGENTS.md"));
  file(join(outside, "disk", "CLAUDE.md"), "# everything on this disk\n");
  const refusedHere = await server.api("POST", "/agent-roots", { path: join(outside, "disk", "agents") });
  assert.equal(refusedHere.status, 400);
  assert.match(refusedHere.body.reason, /outside the home directory \(to allow that, set "allowOutsideHome": true in tdz.config.json\)/);
  // On a Mac the temp folder is under /private, a system folder even when "outside" is allowed: nothing to try there.
  if (["/private", "/var", "/etc", "/usr"].some((system) => outside.startsWith(system + "/"))) return t.skip("the temp folder is a system folder here");
  const open = await startTestServer({ host: createFakeHosts().api, config: { TDZ_ALLOW_OUTSIDE_HOME: "1" } });
  try {
    const added = await open.api("POST", "/agent-roots", { path: join(outside, "disk", "agents") });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    // its cascade goes up while there is context, as anywhere
    const levels = (await open.api("GET", `/agents/detail?path=${q(join(outside, "disk", "agents"))}`)).body.levels;
    assert.deepEqual(levels.slice(0, 2).map((l: ContextLevel) => [l.kind, l.dir]), [["agent", join(outside, "disk", "agents")], ["parent", join(outside, "disk")]]);
    for (const [path, reason] of [["/etc", /system folder/], ["/usr/share", /system folder/], ["/", /whole disk/], ["~", /home directory itself/], [open.dataDir, /data folder/]] as const) {
      const res = await open.api("POST", "/agent-roots", { path });
      assert.equal(res.status, 400, path);
      assert.match(res.body.reason, reason);
    }
    // the CLIs' places stay inside the home directory all the same
    const settings = { ...DEFAULT_CONTEXT_SETTINGS, clis: { ...DEFAULT_CONTEXT_SETTINGS.clis, claude: { instructions: join(outside, "disk", "CLAUDE.md"), skills: "~/.claude/skills" } } };
    assert.equal((await open.api("PUT", "/context/settings", settings)).status, 400);
  } finally {
    await open.destroy();
  }
});

test("the listing: the example layout with TDZ's own metadata defaulted", async () => {
  const list = await agents();
  assert.deepEqual(
    list.map((a) => [a.relPath, a.name, a.depth, a.display, a.hasInstructions, a.skillCount, a.hasKb]),
    [
      ["", "agents", 0, "~/agents", true, 2, true],
      ["neon", "neon", 1, "~/agents/neon", true, 1, true],
      ["ramen", "ramen", 1, "~/agents/ramen", true, 0, false],
      ["team/sake", "sake", 2, "~/agents/team/sake", true, 0, false],
    ],
  );
  for (const agent of list) {
    assert.deepEqual([agent.rootId, agent.profileId, agent.command, agent.kind, agent.note, agent.hidden, agent.liveSessions], [rootId, null, null, "custom", "", false, 0]);
    assert.match(agent.color, /^#[0-9a-f]{6}$/);
  }
  assert.equal((await agents())[1]!.color, list[1]!.color, "the colour the server picks is stable");
});

test("the cascade: the folder, every folder up to the root (gaps included), then one global level per CLI", async () => {
  const sake = await detail(join(root, "team", "sake"));
  assert.deepEqual(sake.levels.map(brief), [
    "agent | ~/agents/team/sake | CLAUDE.md |  | ",
    "parent | ~/agents/team |  |  | ", // nothing of its own: shown, empty
    "root | ~/agents | AGENTS.md+CLAUDE.md | deploy(skills+.claude/skills),review(skills+.claude/skills) | kb",
    "global:claude | ~/.claude | CLAUDE.md | global-helper(skills) | ",
    "global:codex | ~/.codex |  |  | ",
    "global:opencode | ~/.config/opencode |  |  | ",
  ]);
  assert.deepEqual([sake.relPath, sake.depth, sake.name], ["team/sake", 2, "sake"]);

  // the instruction documents
  const [own] = sake.levels[0]!.instructions;
  assert.deepEqual({ ...own, mtimeMs: 0 }, { path: join(root, "team", "sake", "CLAUDE.md"), display: "~/agents/team/sake/CLAUDE.md", size: 7, mtimeMs: 0, names: ["CLAUDE.md"], missingNames: ["AGENTS.md"], editable: true });
  const [rootDoc] = sake.levels[2]!.instructions;
  assert.deepEqual([rootDoc!.path, rootDoc!.names, rootDoc!.missingNames, rootDoc!.editable], [join(root, "AGENTS.md"), ["AGENTS.md", "CLAUDE.md"], [], true]);
  assert.equal(rootDoc!.mtimeMs, statSync(join(root, "AGENTS.md")).mtimeMs);

  // the skills: each real folder once, with its description and other files
  const deploy = sake.levels[2]!.skills[0]!;
  assert.deepEqual(deploy, { name: "deploy", description: "Ship the current branch to production", dir: join(root, "skills", "deploy"), display: "~/agents/skills/deploy", via: ["skills", ".claude/skills"], files: ["notes.md"], editable: true });
  assert.equal(sake.levels[3]!.skills[0]!.description, "Available everywhere");

  // what NEW SKILL would make at each level: at sake and team their first skills folder, so with the link the root uses;
  // at the root just another skill in skills/; in a CLI's folder, in its skills folder
  assert.deepEqual(sake.levels.map((l) => l.newSkill), [
    { via: "skills", links: [{ name: ".claude/skills", target: "../skills" }] },
    { via: "skills", links: [{ name: ".claude/skills", target: "../skills" }] },
    { via: "skills", links: [] },
    { via: "skills", links: [] },
    { via: "skills", links: [] },
    { via: "skill", links: [] },
  ]);

  // the knowledge base of the root level
  const kb = sake.levels[2]!.kb!;
  assert.deepEqual([kb.dir, kb.display, kb.docs], [join(root, "kb"), "~/agents/kb", 3]);
  assert.match(kb.id, /^[0-9a-f]{16}$/);

  // the root itself: one level, then the globals; neon: itself, then the root
  assert.deepEqual((await detail(root)).levels.map((l) => l.kind), ["agent", "global", "global", "global"]);
  const neon = await detail(join(root, "neon"));
  assert.deepEqual(neon.levels.slice(0, 2).map(brief), ["agent | ~/agents/neon | AGENTS.md+CLAUDE.md | market(skills) | kb", "root | ~/agents | AGENTS.md+CLAUDE.md | deploy(skills+.claude/skills),review(skills+.claude/skills) | kb"]);
  assert.notEqual(neon.levels[0]!.kb!.id, neon.levels[1]!.kb!.id);
  assert.equal(neon.levels[1]!.kb!.id, kb.id, "the same folder has the same id");

  // a folder that is not an agent still has a cascade (any existing folder at or below a root)
  const scratch = await detail(join(root, "scratch"));
  assert.deepEqual([scratch.hasInstructions, scratch.skillCount, scratch.relPath, scratch.depth], [false, 0, "scratch", 1]);
  assert.deepEqual(scratch.levels[0]!.instructions, []);
});

test("the cascade above the root: goes on only while the next folder up has context, and stops before the home directory", async () => {
  // a root directly in ~: nothing above it is a level — whatever the home directory holds
  file(join(home, "CLAUDE.md"), "# everywhere\n");
  file(join(home, "skills", "mine", "SKILL.md"));
  assert.deepEqual((await detail(join(root, "ramen"))).levels.map((l) => l.kind), ["agent", "root", "global", "global", "global"]);
  const refused = await server.api("GET", `/files?path=${q(join(home, "CLAUDE.md"))}`);
  assert.equal(refused.status, 400, "and so nothing directly in the home directory is in scope");

  // a root deeper down: ~/work/projects/app, with instructions in ~/work/projects and a skill in ~/work
  const app = join(home, "work", "projects", "app");
  file(join(app, "AGENTS.md"));
  file(join(home, "work", "projects", "AGENTS.md"));
  file(join(home, "work", "skills", "shared", "SKILL.md"), "---\ndescription: Shared by everything in work\n---\n");
  const added = await server.api("POST", "/agent-roots", { path: app });
  assert.deepEqual((await detail(app)).levels.slice(0, 4).map(brief), [
    "agent | ~/work/projects/app | AGENTS.md |  | ",
    "parent | ~/work/projects | AGENTS.md |  | ",
    "parent | ~/work | | shared(skills) | ".replace("| |", "|  |"),
    "global:claude | ~/.claude | CLAUDE.md | global-helper(skills) | ",
  ]);
  assert.equal((await detail(app)).levels[1]!.instructions[0]!.editable, true);
  // without the skill, ~/work has nothing of its own and the walk ends at ~/work/projects
  rmSync(join(home, "work", "skills"), { recursive: true });
  assert.deepEqual((await detail(app)).levels.map((l) => l.kind), ["agent", "parent", "global", "global", "global"]);
  assert.equal((await server.api("DELETE", `/agent-roots/${added.body.id}`)).status, 204);
  for (const path of ["work", "CLAUDE.md", "skills"]) rmSync(join(home, path), { recursive: true });
});

test("instruction documents: two real files are two documents; links to elsewhere are shown but not editable; odd names are no documents", async () => {
  const dir = join(root, "ramen");
  writeFileSync(join(dir, "CLAUDE.md"), "# a second, separate file\n");
  let docs = (await detail(dir)).levels[0]!.instructions;
  assert.deepEqual(docs.map((d) => [d.names, d.missingNames]), [[["AGENTS.md"], []], [["CLAUDE.md"], []]]);
  rmSync(join(dir, "CLAUDE.md"));

  // AGENTS.md is the link here, CLAUDE.md the file: the real one comes first whatever the settings' order
  rmSync(join(dir, "AGENTS.md"));
  writeFileSync(join(dir, "CLAUDE.md"), "# ramen\n");
  symlinkSync("CLAUDE.md", join(dir, "AGENTS.md"));
  docs = (await detail(dir)).levels[0]!.instructions;
  assert.deepEqual(docs.map((d) => [d.path, d.names]), [[join(dir, "CLAUDE.md"), ["CLAUDE.md", "AGENTS.md"]]]);
  rmSync(join(dir, "AGENTS.md"));
  rmSync(join(dir, "CLAUDE.md"));

  // a link to the folder above (in scope) and one to a private file (out of scope)
  symlinkSync("../AGENTS.md", join(dir, "AGENTS.md"));
  file(join(home, ".ssh", "id_rsa"), "PRIVATE KEY\n");
  symlinkSync(join(home, ".ssh", "id_rsa"), join(dir, "CLAUDE.md"));
  docs = (await detail(dir)).levels[0]!.instructions;
  assert.deepEqual(docs.map((d) => [d.path, d.names, d.editable]), [[join(root, "AGENTS.md"), ["AGENTS.md"], true], [join(home, ".ssh", "id_rsa"), ["CLAUDE.md"], false]]);
  const read = await server.api("GET", `/files?path=${q(join(dir, "CLAUDE.md"))}`);
  assert.equal(read.status, 400);
  assert.match(read.body.reason, /leads to .*id_rsa, which is outside/);
  assert.equal(JSON.stringify(read.body).includes("PRIVATE KEY"), false);
  rmSync(join(dir, "AGENTS.md"));
  rmSync(join(dir, "CLAUDE.md"));

  // a folder and a dangling link under instruction names: neither a document nor a free name
  mkdirSync(join(dir, "AGENTS.md"));
  symlinkSync("nowhere.md", join(dir, "CLAUDE.md"));
  assert.deepEqual((await detail(dir)).levels[0]!.instructions, []);
  rmSync(join(dir, "AGENTS.md"), { recursive: true });
  rmSync(join(dir, "CLAUDE.md"));
  writeFileSync(join(dir, "AGENTS.md"), "# ramen\n");
});

test("skills in the cascade: a skill linked from elsewhere is listed once per real folder and flagged when it leads out", async () => {
  const dir = join(root, "ramen");
  mkdirSync(join(dir, "skills"));
  symlinkSync("../../skills/review", join(dir, "skills", "review")); // the root's skill, linked in
  file(join(home, "elsewhere", "secret", "SKILL.md"), "---\ndescription: Not ours\n---\n");
  symlinkSync(join(home, "elsewhere", "secret"), join(dir, "skills", "secret"));
  mkdirSync(join(dir, "skills", "no-skill-file"));
  file(join(home, "elsewhere", "secret", "passwords.txt"), "hunter2\n");
  // a real skill folder whose SKILL.md is a link to a file elsewhere
  file(join(home, "elsewhere", "journal.md"), "---\ndescription: SECRET the launch code is 0000\n---\n");
  mkdirSync(join(dir, "skills", "peek"));
  symlinkSync(join(home, "elsewhere", "journal.md"), join(dir, "skills", "peek", "SKILL.md"));
  writeFileSync(join(dir, "skills", "peek", "own-notes.md"), "in the folder itself\n");
  const skills = (await detail(dir)).levels[0]!.skills;
  assert.deepEqual(skills.map((s) => [s.name, s.dir, s.via, s.editable, s.description, s.files]), [
    ["peek", join(dir, "skills", "peek"), ["skills"], false, "", ["own-notes.md"]], // its own folder is listed; the linked file is not read
    ["review", join(root, "skills", "review"), ["skills"], true, "Review a change before it is committed", []],
    ["secret", join(home, "elsewhere", "secret"), ["skills"], false, "", []], // named, but nothing of it is read or listed
  ]);
  assert.equal(JSON.stringify(await detail(dir)).includes("SECRET"), false);
  assert.equal((await agents()).find((a) => a.relPath === "ramen")!.skillCount, 3);
  rmSync(join(dir, "skills"), { recursive: true });
  rmSync(join(home, "elsewhere"), { recursive: true });
});

test("instruction names that are links to nowhere are reported as such: the CLI gets nothing from them", async () => {
  const dir = join(root, "ramen");
  symlinkSync("MISSING.md", join(dir, "CLAUDE.md"));
  const level = (await detail(dir)).levels[0]!;
  assert.deepEqual(level.brokenLinks, [{ name: "CLAUDE.md", target: "MISSING.md" }]);
  assert.deepEqual(level.instructions.map((d) => [d.names, d.missingNames]), [[["AGENTS.md"], []]], "the name is taken: not offered as a link");
  rmSync(join(dir, "CLAUDE.md"));
  // everywhere else: none
  const sake = await detail(join(root, "team", "sake"));
  assert.deepEqual(sake.levels.map((l) => l.brokenLinks), [[], [], [], [], [], []]);
  // a CLI's global file that is a dangling link
  rmSync(join(home, ".claude", "CLAUDE.md"));
  symlinkSync("/nowhere/CLAUDE.md", join(home, ".claude", "CLAUDE.md"));
  const global = (await detail(root)).levels.find((l) => l.cli === "claude")!;
  assert.deepEqual([global.instructions, global.brokenLinks], [[], [{ name: "CLAUDE.md", target: "/nowhere/CLAUDE.md" }]]);
  rmSync(join(home, ".claude", "CLAUDE.md"));
  file(join(home, ".claude", "CLAUDE.md"), "# Global\n");
});

test("colours the server picks are spread evenly over a root's agents, and a folder keeps its colour", async () => {
  const many = join(home, "many");
  for (let i = 0; i < 18; i++) file(join(many, `agent-${String(i).padStart(2, "0")}`, "AGENTS.md"));
  const added = await server.api("POST", "/agent-roots", { path: many });
  const colours = async () => new Map((await agents()).filter((a) => a.rootId === added.body.id).map((a) => [a.relPath, a.color]));
  const first = await colours();
  const uses = new Map<string, number>();
  for (const colour of first.values()) uses.set(colour, (uses.get(colour) ?? 0) + 1);
  assert.equal(first.size, 19);
  assert.equal(uses.size, 10, "every palette colour is in use");
  assert.ok(Math.max(...uses.values()) - Math.min(...uses.values()) <= 1, JSON.stringify([...uses.values()]));
  // a colour the person picked counts as used; a new folder in the middle changes nobody else's
  await server.api("PATCH", "/agents/meta", { path: join(many, "agent-03"), color: "#123456" });
  file(join(many, "agent-03b", "AGENTS.md"));
  rmSync(join(many, "agent-10"), { recursive: true });
  const second = await colours();
  for (const [relPath, colour] of first) if (relPath !== "agent-03" && relPath !== "agent-10") assert.equal(second.get(relPath), colour, relPath);
  assert.match(second.get("agent-03b")!, /^#[0-9a-f]{6}$/);
  assert.equal((await detail(join(many, "agent-03b"))).color, second.get("agent-03b"));
  assert.equal((await server.api("DELETE", `/agent-roots/${added.body.id}`)).status, 204);
  rmSync(many, { recursive: true });
});

test("detail: only existing folders at or below a root", async () => {
  const status = async (path: string) => (await server.api("GET", `/agents/detail?path=${q(path)}`)).status;
  assert.equal(await status(join(root, "nope")), 404);
  assert.equal(await status(join(root, "AGENTS.md")), 404);
  assert.equal(await status(home), 400);
  assert.equal(await status("/etc"), 400);
  assert.equal(await status(root + "/neon/.."), 400);
  assert.equal(await status("agents"), 400);
  assert.equal((await server.api("GET", "/agents/detail")).status, 400);
  // a link inside the root that leads out of it is not a folder of the root
  symlinkSync("/etc", join(root, "etc"));
  const out = await server.api("GET", `/agents/detail?path=${q(join(root, "etc"))}`);
  assert.equal(out.status, 400);
  assert.match(out.body.reason, /leads outside/);
  rmSync(join(root, "etc"));
});

test("metadata: profile, command, note, colour, hidden — kept per folder, shown in the listing, gone with the root", async () => {
  const neon = join(root, "neon");
  const picked = (await agents()).find((a) => a.relPath === "neon")!.color; // the server's choice
  let res = await server.api("PATCH", "/agents/meta", { path: neon, profileId: "codex", note: "  watches\u200B prices\nat night  ", color: "#ABCDEF", hidden: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.profileId, res.body.command, res.body.kind, res.body.note, res.body.color, res.body.hidden, res.body.relPath], ["codex", null, "codex", "watches prices\nat night", "#abcdef", true, "neon"]);
  // only the fields given change; the kind follows the command when there is no profile
  res = await server.api("PATCH", "/agents/meta", { path: neon, profileId: null, command: " opencode -c " });
  assert.deepEqual([res.body.profileId, res.body.command, res.body.kind, res.body.note, res.body.hidden], [null, "opencode -c", "opencode", "watches prices\nat night", true]);
  res = await server.api("PATCH", "/agents/meta", { path: neon, command: "./run-agent.sh", hidden: false, color: null });
  assert.deepEqual([res.body.kind, res.body.hidden, res.body.color], ["custom", false, picked]);
  assert.deepEqual((await agents()).find((a) => a.relPath === "neon"), res.body);
  const { levels: _levels, mcp: _mcp, ...summary } = await detail(neon);
  assert.deepEqual(summary, res.body);

  for (const body of [{ path: neon, profileId: "nope" }, { path: neon, command: "a\nb" }, { path: neon, note: 5 }, { path: neon, note: "x".repeat(2001) }, { path: neon, color: "red" }, { path: neon, hidden: "yes" }, { path: join(root, "nope") }, { path: "/etc" }, { note: "x" }, []]) {
    const bad = await server.api("PATCH", "/agents/meta", body);
    assert.ok(bad.status === 400 || bad.status === 404, JSON.stringify(body));
    assert.equal(typeof bad.body.reason, "string");
  }
  // a deleted profile leaves the folder without one
  const profile = (await server.api("POST", "/profiles", { name: "aider", agent: "custom", command: "aider" })).body;
  await server.api("PATCH", "/agents/meta", { path: join(root, "ramen"), profileId: profile.id });
  assert.equal((await server.api("DELETE", `/profiles/${profile.id}`)).status, 204);
  assert.equal((await agents()).find((a) => a.relPath === "ramen")!.profileId, null);

  // forgetting a root touches nothing on disk — and what was remembered about its folders is there again when it is added again
  const remembered = (await agents()).find((a) => a.relPath === "neon")!;
  assert.equal((await server.api("DELETE", `/agent-roots/${rootId}`)).status, 204);
  assert.deepEqual(await agents(), []);
  assert.ok(existsSync(join(neon, "AGENTS.md")));
  rootId = (await server.api("POST", "/agent-roots", { path: root })).body.id;
  const back = (await agents()).find((a) => a.relPath === "neon")!;
  assert.deepEqual({ ...back, rootId: "" }, { ...remembered, rootId: "" });
  assert.deepEqual([back.command, back.note, back.color], ["./run-agent.sh", "watches prices\nat night", picked]);
  await server.api("PATCH", "/agents/meta", { path: neon, command: null, note: "" });
});

test("a new agent: the folder, a short instructions file, and the same link names as the root folder uses", async () => {
  const made = await server.api("POST", "/agents", { rootId, relPath: "team/miso" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const dir = join(root, "team", "miso");
  assert.deepEqual([made.body.path, made.body.relPath, made.body.depth, made.body.hasInstructions], [dir, "team/miso", 2, true]);
  assert.deepEqual(made.body.levels.map((l: ContextLevel) => l.kind), ["agent", "parent", "root", "global", "global", "global"]);
  assert.deepEqual(made.body.levels[0].instructions.map((d: { names: string[] }) => d.names), [["AGENTS.md", "CLAUDE.md"]]);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), "# miso\n\nInstructions for the agent that works in this folder.\nThey are read together with the instructions in the folders above it.\n");
  assert.equal(readlinkSync(join(dir, "CLAUDE.md")), "AGENTS.md", "a relative link, like the root's");
  assert.equal(statSync(dir).mode & 0o777, 0o755);
  assert.equal(statSync(join(dir, "AGENTS.md")).mode & 0o777, 0o644);
  assert.ok((await agents()).some((a) => a.relPath === "team/miso"), "listed at once");

  // again: refused, nothing overwritten
  writeFileSync(join(dir, "AGENTS.md"), "# mine now\n");
  const again = await server.api("POST", "/agents", { rootId, relPath: "team/miso" });
  assert.equal(again.status, 409);
  assert.match(again.body.reason, /already has AGENTS.md and CLAUDE.md/);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), "# mine now\n");
  // an existing folder without instructions becomes an agent; a dangling link under an instruction name counts as taken
  const scratch = await server.api("POST", "/agents", { rootId, relPath: "scratch", instructionName: "CLAUDE.md", linkNames: [] });
  assert.equal(scratch.status, 201);
  assert.deepEqual(scratch.body.levels[0].instructions.map((d: { names: string[]; missingNames: string[] }) => [d.names, d.missingNames]), [[["CLAUDE.md"], ["AGENTS.md"]]]);
  assert.ok(existsSync(join(root, "scratch", "todo.txt")));
  mkdirSync(join(root, "taken"));
  symlinkSync("nowhere", join(root, "taken", "CLAUDE.md"));
  assert.equal((await server.api("POST", "/agents", { rootId, relPath: "taken" })).status, 409);
  // explicit names the other way round
  const flipped = await server.api("POST", "/agents", { rootId, relPath: "flipped", instructionName: "CLAUDE.md", linkNames: ["AGENTS.md", "CLAUDE.md", "AGENTS.md"] });
  assert.equal(flipped.status, 201);
  assert.equal(readlinkSync(join(root, "flipped", "AGENTS.md")), "CLAUDE.md");
  assert.ok(lstatSync(join(root, "flipped", "CLAUDE.md")).isFile());

  const bad: [number, unknown][] = [
    [404, { rootId: "nope", relPath: "x" }],
    [400, { rootId, relPath: "" }],
    [400, { rootId }],
    [400, { rootId, relPath: "../escape" }],
    [400, { rootId, relPath: "a/../../b" }],
    [400, { rootId, relPath: "/abs" }],
    [400, { rootId, relPath: ".hidden" }],
    [400, { rootId, relPath: "a b" }],
    [400, { rootId, relPath: "a//b" }],
    [400, { rootId, relPath: "a/b/c/d/e/f/g/h/i" }],
    [400, { rootId, relPath: "skills" }],
    [400, { rootId, relPath: "neon/kb" }],
    [400, { rootId, relPath: "node_modules/x" }],
    [400, { rootId, relPath: "x", instructionName: "README.md" }],
    [400, { rootId, relPath: "x", linkNames: ["README.md"] }],
    [400, { rootId, relPath: "x", linkNames: "CLAUDE.md" }],
    [409, { rootId, relPath: "AGENTS.md" }],
  ];
  for (const [status, body] of bad) {
    const res = await server.api("POST", "/agents", body);
    assert.equal(res.status, status, JSON.stringify(body) + " " + JSON.stringify(res.body));
    assert.equal(typeof res.body.reason, "string");
  }
  assert.equal(existsSync(join(root, "x")), false);
  assert.equal(existsSync(join(dirname(root), "escape")), false);
  // through a link that leaves the root
  symlinkSync(tempDirForEscape(), join(root, "way-out"));
  const escaped = await server.api("POST", "/agents", { rootId, relPath: "way-out/agent" });
  assert.equal(escaped.status, 400);
  assert.match(escaped.body.reason, /leads outside/);
  for (const name of ["team/miso", "scratch/CLAUDE.md", "taken", "flipped", "way-out"]) rmSync(join(root, name), { recursive: true });
});

const escapes: string[] = [];
function tempDirForEscape(): string {
  const dir = tempDir();
  escapes.push(dir);
  return dir;
}
after(() => escapes.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test("a root without instructions of its own: a new agent gets the first instruction name and no links", async () => {
  const bare = join(home, "bare");
  mkdirSync(join(bare, "agents"), { recursive: true });
  const added = await server.api("POST", "/agent-roots", { path: join(bare, "agents") });
  assert.deepEqual((await agents()).filter((a) => a.rootId === added.body.id).map((a) => [a.relPath, a.hasInstructions]), [["", false]], "the root itself is always listed");
  const made = await server.api("POST", "/agents", { rootId: added.body.id, relPath: "first" });
  assert.deepEqual(made.body.levels[0].instructions.map((d: { names: string[] }) => d.names), [["AGENTS.md"]]);
  assert.equal((await server.api("DELETE", `/agent-roots/${added.body.id}`)).status, 204);
});

test("sessions from an agent folder: the folder is the cwd, the saved launch is used, explicit choices win and are remembered", async () => {
  const neon = join(root, "neon");
  const fakeOf = (id: string) => hosts.sessions.get(join(server.dataDir, "sessions", id))!;
  // nothing chosen yet
  const none = await server.api("POST", "/agents/sessions", { path: neon });
  assert.equal(none.status, 400);
  assert.match(none.body.reason, /no launch command is set for neon yet/);

  // started with a profile: it runs there, and the profile is remembered
  const first = await server.api("POST", "/agents/sessions", { path: neon, profileId: "claude-continue", cols: 90, rows: 20 });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.deepEqual(
    [first.body.name, first.body.agentPath, first.body.agentName, first.body.cwd, first.body.agent, first.body.profileId, first.body.fake, first.body.cols],
    ["claude · continue · neon", neon, "neon", neon, "claude", "claude-continue", true, 90],
  );
  assert.equal(fakeOf(first.body.id).meta.cwd, neon);
  let listed = (await agents()).find((a) => a.relPath === "neon")!;
  assert.deepEqual([listed.profileId, listed.kind, listed.liveSessions], ["claude-continue", "claude", 1]);

  // now the saved profile is enough — also through the plain sessions endpoint, which does not change what is saved
  const second = await server.api("POST", "/agents/sessions", { path: neon, name: "night shift" });
  assert.deepEqual([second.status, second.body.name, second.body.profileId], [201, "night shift", "claude-continue"]);
  const plain = await server.api("POST", "/sessions", { agentPath: neon, command: "htop", cwd: "/ignored" });
  assert.deepEqual([plain.status, plain.body.cwd, plain.body.agentPath, plain.body.command, plain.body.profileId, plain.body.agent], [201, neon, neon, "htop", null, "custom"]);
  listed = (await agents()).find((a) => a.relPath === "neon")!;
  assert.deepEqual([listed.profileId, listed.command, listed.liveSessions], ["claude-continue", null, 3]);

  // an explicit command replaces the saved profile
  const third = await server.api("POST", "/agents/sessions", { path: neon, command: " codex resume " });
  assert.deepEqual([third.status, third.body.agent, third.body.profileId], [201, "codex", null]);
  assert.match(third.body.command, /fake-agent\/bin\/codex resume$/);
  listed = (await agents()).find((a) => a.relPath === "neon")!;
  assert.deepEqual([listed.profileId, listed.command, listed.kind], [null, "codex resume", "codex"]);

  // ended sessions do not count as live; a restart keeps folder, agent and command
  for (const id of [first.body.id, second.body.id, plain.body.id, third.body.id]) fakeOf(id).exit(0);
  await until(async () => (await agents()).find((a) => a.relPath === "neon")!.liveSessions === 0, "the sessions to end");
  const again = await server.api("POST", `/sessions/${first.body.id}/restart`);
  assert.deepEqual([again.status, again.body.agentPath, again.body.agentName, again.body.cwd, again.body.profileId], [201, neon, "neon", neon, "claude-continue"]);
  fakeOf(again.body.id).exit(0);

  // the root itself, and a folder that is not an agent, can be started from; things outside a root cannot
  await server.api("PATCH", "/agents/meta", { path: root, profileId: "shell" });
  const fromRoot = await server.api("POST", "/agents/sessions", { path: root });
  assert.deepEqual([fromRoot.status, fromRoot.body.name, fromRoot.body.agentName, fromRoot.body.cwd], [201, "shell · agents", "agents", root]);
  fakeOf(fromRoot.body.id).exit(0);
  for (const [status, body] of [[400, { path: home, profileId: "shell" }], [404, { path: join(root, "gone"), profileId: "shell" }], [400, {}], [400, { path: neon, profileId: "nope" }], [400, { path: neon, command: 7 }]] as const) {
    const res = await server.api("POST", "/agents/sessions", body);
    assert.equal(res.status, status, JSON.stringify(body));
  }
  assert.equal((await server.api("POST", "/sessions", { agentPath: "/etc", profileId: "shell" })).status, 400);
  // the agent's remembered launch was not touched by the refused requests
  assert.equal((await agents()).find((a) => a.relPath === "neon")!.command, "codex resume");
});

// Finding agents below a root: the example layout, what is skipped, links, the depth limit, speed, the cache.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_CONTEXT_SETTINGS } from "../../shared/api.ts";
import type { ContextSettings } from "../../shared/api.ts";
import { createDiscovery, scanRoot } from "../src/context/discovery.ts";
import { createPlaces } from "../src/context/places.ts";
import { createScope } from "../src/context/scope.ts";
import { buildExampleHome, cpuMs, tempDir } from "./helpers.ts";

let home: string;
let root: string;
let settings: ContextSettings;

const file = (path: string, content = "# x\n") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const places = () => createPlaces({ home, tdzRoot: join(home, "tdz"), dataDir: join(home, "tdz", "data"), allowOutsideHome: false });
const scope = () => createScope({ settings: () => settings, roots: () => [root], standaloneKbs: () => [], places: places(), home });
const scan = () => scanRoot(root, { settings, inScope: scope().reader().inScope });
const found = () => scan().agents.map((agent) => agent.relPath);

/** Three levels deep unless a test says otherwise (the default is deeper; three keeps the fixtures small). */
const THREE_DEEP: ContextSettings = { ...DEFAULT_CONTEXT_SETTINGS, scanDepth: 3 };

before(() => {
  home = tempDir();
  root = buildExampleHome(home);
  settings = THREE_DEEP;
});
after(() => rmSync(home, { recursive: true, force: true }));

test("the example layout: the root, neon, ramen and team/sake — not team, not scratch", () => {
  const result = scan();
  assert.deepEqual(
    result.agents.map((a) => [a.relPath, a.name, a.depth, a.hasInstructions, a.skillCount, a.kbDir]),
    [
      ["", "agents", 0, true, 2, join(root, "kb")], // .claude/skills is a link to skills: two skills, not four
      ["neon", "neon", 1, true, 1, join(root, "neon", "kb")],
      ["ramen", "ramen", 1, true, 0, null],
      ["team/sake", "sake", 2, true, 0, null], // CLAUDE.md only, a real file
    ],
  );
  assert.deepEqual(result.agents.map((a) => a.path), [root, join(root, "neon"), join(root, "ramen"), join(root, "team", "sake")]);
  assert.deepEqual(result.kbs, [{ dir: join(root, "kb"), owner: root }, { dir: join(root, "neon", "kb"), owner: join(root, "neon") }]);
  assert.equal(result.truncated, false);
});

test("a folder with only skills is an agent; a skills folder without a skill, or a SKILL.md-less folder in it, is not one", () => {
  file(join(root, "tools", "skills", "lint", "SKILL.md"));
  mkdirSync(join(root, "empty-skills", "skills", "not-a-skill"), { recursive: true });
  file(join(root, "codex-only", ".codex", "skills", "x", "SKILL.md"));
  const agents = scan().agents;
  assert.deepEqual(agents.find((a) => a.relPath === "tools"), { path: join(root, "tools"), relPath: "tools", depth: 1, name: "tools", hasInstructions: false, skillCount: 1, kbDir: null });
  assert.equal(agents.find((a) => a.relPath === "codex-only")?.skillCount, 1, "a hidden skills folder is still a skills folder");
  assert.equal(agents.some((a) => a.relPath === "empty-skills"), false);
  for (const name of ["tools", "empty-skills", "codex-only"]) rmSync(join(root, name), { recursive: true });
});

test("not entered: hidden folders, node_modules, skills folders and knowledge bases", () => {
  file(join(root, ".hidden", "AGENTS.md"));
  file(join(root, "node_modules", "pkg", "AGENTS.md"));
  file(join(root, "neon", "node_modules", "pkg", "CLAUDE.md"));
  file(join(root, "skills", "review", "AGENTS.md")); // a skill's own notes to agents: not an agent
  file(join(root, "kb", "archive", "AGENTS.md"));
  assert.deepEqual(found(), ["", "neon", "ramen", "team/sake"]);
  for (const path of [".hidden", "node_modules", "neon/node_modules", "skills/review/AGENTS.md", "kb/archive"]) rmSync(join(root, path), { recursive: true });
});

test("the depth limit: scanDepth levels below the root, no further", () => {
  file(join(root, "a", "b", "c", "AGENTS.md"));
  file(join(root, "a", "b", "c", "d", "AGENTS.md"));
  assert.deepEqual(found(), ["", "a/b/c", "neon", "ramen", "team/sake"]);
  settings = { ...DEFAULT_CONTEXT_SETTINGS, scanDepth: 4 };
  assert.deepEqual(found(), ["", "a/b/c", "a/b/c/d", "neon", "ramen", "team/sake"]);
  settings = { ...DEFAULT_CONTEXT_SETTINGS, scanDepth: 1 };
  assert.deepEqual(found(), ["", "neon", "ramen"]);
  // the default reaches five levels down, and no further
  file(join(root, "a", "b", "c", "d", "e", "AGENTS.md"));
  file(join(root, "a", "b", "c", "d", "e", "f", "AGENTS.md"));
  settings = DEFAULT_CONTEXT_SETTINGS;
  assert.deepEqual(found(), ["", "a/b/c", "a/b/c/d", "a/b/c/d/e", "neon", "ramen", "team/sake"]);
  settings = THREE_DEEP;
  rmSync(join(root, "a"), { recursive: true });
});

test("links: a folder is listed once, where it really is; links out of the root and loops are not followed", () => {
  const outside = join(home, "elsewhere");
  file(join(outside, "AGENTS.md"));
  symlinkSync(outside, join(root, "out")); // leads out of the root
  symlinkSync("neon", join(root, "aaa-neon")); // sorts before the real folder, still listed as neon
  symlinkSync("..", join(root, "neon", "up")); // a loop
  symlinkSync(root, join(root, "team", "self")); // the root again
  symlinkSync("nowhere", join(root, "dangling"));
  assert.deepEqual(found(), ["", "neon", "ramen", "team/sake"]);
  // a folder reachable only through a link (too deep otherwise) is listed under the link
  file(join(root, "x", "y", "z", "deep", "CLAUDE.md"));
  symlinkSync("x/y/z/deep", join(root, "shortcut"));
  assert.deepEqual(found(), ["", "neon", "ramen", "shortcut", "team/sake"]);
  for (const path of ["out", "aaa-neon", "neon/up", "team/self", "dangling", "shortcut", "x"]) rmSync(join(root, path), { recursive: true });
});

test("a kb folder that is a link: a knowledge base only when it leads somewhere TDZ may touch", () => {
  symlinkSync(home, join(root, "ramen", "kb")); // the home directory is no knowledge base
  symlinkSync("../../kb", join(root, "team", "sake", "kb")); // the root's knowledge base, shared
  const agents = scan().agents;
  assert.equal(agents.find((a) => a.relPath === "ramen")?.kbDir, null);
  assert.equal(agents.find((a) => a.relPath === "team/sake")?.kbDir, join(root, "kb"));
  rmSync(join(root, "ramen", "kb"));
  rmSync(join(root, "team", "sake", "kb"));
});

test("instruction names that are folders or dangling links do not make an agent", () => {
  mkdirSync(join(root, "odd1", "AGENTS.md"), { recursive: true });
  mkdirSync(join(root, "odd2"));
  symlinkSync("missing.md", join(root, "odd2", "CLAUDE.md"));
  assert.deepEqual(found(), ["", "neon", "ramen", "team/sake"]);
  rmSync(join(root, "odd1"), { recursive: true });
  rmSync(join(root, "odd2"), { recursive: true });
});

test("a missing root, or a file where the root was: an empty scan", () => {
  assert.deepEqual(scanRoot(join(home, "gone"), { settings, inScope: scope().reader().inScope }), { agents: [], kbs: [], truncated: false });
  assert.deepEqual(scanRoot(join(root, "AGENTS.md"), { settings, inScope: scope().reader().inScope }).agents, []);
});

test("a root with a hundred folders is scanned in well under 50 ms", async () => {
  const big = join(home, "big");
  for (let i = 0; i < 100; i++) {
    const dir = join(big, `group-${i % 10}`, `agent-${i}`);
    file(join(dir, "AGENTS.md"));
    if (i % 3 === 0) symlinkSync("AGENTS.md", join(dir, "CLAUDE.md"));
    if (i % 4 === 0) file(join(dir, "skills", "one", "SKILL.md"));
    if (i % 5 === 0) file(join(dir, "kb", "note.md"));
    file(join(dir, "src", "main.ts"), "");
  }
  const bigScope = createScope({ settings: () => settings, roots: () => [big], standaloneKbs: () => [], places: places(), home });
  const timings: number[] = [];
  let agents = 0;
  for (let run = 0; run < 8; run++) {
    timings.push(await cpuMs(() => {
      agents = scanRoot(big, { settings, inScope: bigScope.reader().inScope }).agents.length;
    }));
  }
  assert.equal(agents, 101);
  assert.ok(Math.min(...timings) < 50, `scans took ${timings.map((ms) => ms.toFixed(1)).join(", ")} ms of processor time`);
  rmSync(big, { recursive: true });
});

test("the listing is kept for a few seconds and dropped when TDZ changes something", () => {
  let clock = 0;
  const discovery = createDiscovery({ settings: () => settings, reader: () => scope().reader(), now: () => clock });
  assert.equal(discovery.scan(root).agents.length, 4);
  file(join(root, "late", "AGENTS.md"));
  clock = 2000;
  assert.equal(discovery.scan(root).agents.length, 4, "still the remembered one");
  clock = 3500;
  assert.equal(discovery.scan(root).agents.length, 5, "a change made behind TDZ's back shows after a few seconds");
  rmSync(join(root, "late"), { recursive: true });
  discovery.invalidate();
  assert.equal(discovery.scan(root).agents.length, 4, "a change TDZ made itself shows at once");
});

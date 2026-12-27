// Which places may anchor the scope rule: agent roots, stand-alone knowledge bases, the CLIs' user-level files.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createPlaces } from "../src/context/places.ts";
import { tempDir } from "./helpers.ts";

let base: string;
let home: string;
let repo: string;
let data: string;

before(() => {
  base = tempDir();
  home = join(base, "Users", "me");
  repo = join(home, "tdz");
  data = join(repo, "data");
  for (const dir of [join(home, "agents"), join(home, ".ssh"), join(home, ".claude"), join(home, "Library", "Keychains"), join(repo, "examples", "agents"), join(repo, "server"), data, join(base, "Volumes", "disk", "agents")]) mkdirSync(dir, { recursive: true });
});
after(() => rmSync(base, { recursive: true, force: true }));

const places = (allowOutsideHome = false) => createPlaces({ home, tdzRoot: repo, dataDir: data, allowOutsideHome });

test("agent roots and knowledge bases: a folder of one's own inside the home directory", () => {
  const { folderProblem } = places();
  for (const ok of [join(home, "agents"), join(home, "agents", "neon"), join(home, "work", "not-there-yet"), join(home, ".config", "agents"), join(repo, "examples", "agents")]) assert.equal(folderProblem(ok), null, ok);
  const refused: [string, RegExp][] = [
    ["/", /whole disk/],
    [home, /home directory itself/],
    [join(base, "Users"), /home directory itself \(or a folder above it\)/],
    [base, /above it/],
    [join(home, ".ssh"), /keys and credentials/],
    [join(home, ".ssh", "keys"), /keys and credentials/],
    [join(home, ".SSH"), /keys and credentials/], // the person's disk ignores case
    [join(home, "Library", "Keychains", "login"), /keys and credentials/],
    [join(home, ".aws"), /keys and credentials/],
    [join(home, ".claude"), /hidden folder of the home directory/],
    [join(home, ".config"), /hidden folder/],
    [repo, /TDZ's own folder/],
    [join(repo, "server"), /inside TDZ's own folder/],
    [join(repo, "examples"), null as unknown as RegExp],
    [data, /data folder/],
    [join(data, "trash"), /data folder/],
    ["/etc", /outside the home directory.*allowOutsideHome/],
    [join(base, "Volumes", "disk", "agents"), /outside the home directory/],
    ["agents", /absolute/],
  ];
  for (const [path, reason] of refused) {
    if (reason === null) assert.equal(folderProblem(path), null, path);
    else assert.match(folderProblem(path) ?? "(allowed)", reason, path);
  }
});

test("what a path really is decides, not how it is spelled", () => {
  const { folderProblem, cliPathProblem } = places();
  symlinkSync(join(home, ".ssh"), join(home, "innocent"));
  symlinkSync("/etc", join(home, "etc-link"));
  symlinkSync(home, join(home, "agents", "loop-home"));
  symlinkSync(join(home, "agents"), join(base, "outside-link-to-agents"));
  assert.match(folderProblem(join(home, "innocent"))!, /keys and credentials/);
  assert.match(folderProblem(join(home, "etc-link"))!, /outside the home directory/);
  assert.match(folderProblem(join(home, "agents", "loop-home"))!, /home directory itself/);
  assert.equal(folderProblem(join(base, "outside-link-to-agents")), null, "a link from elsewhere to a good folder is that folder");
  assert.match(cliPathProblem(join(home, "innocent", "skills"), "skills")!, /keys and credentials/);
  assert.match(cliPathProblem(join(home, "etc-link", "AGENTS.md"), "instructions")!, /inside the home directory/);
  assert.match(cliPathProblem(join(home, "innocent", "AGENTS.md"), "instructions")!, /keys and credentials/, "the folder it sits in is followed");
  // An instructions FILE that is itself a link is judged by where it sits: what the link leads to is for the scope rule, when the file is opened.
  symlinkSync("/etc/hostname", join(home, ".claude", "CLAUDE.md"));
  assert.equal(cliPathProblem(join(home, ".claude", "CLAUDE.md"), "instructions"), null);
  symlinkSync("/etc", join(home, ".claude", "skills"));
  assert.match(cliPathProblem(join(home, ".claude", "skills"), "skills")!, /inside the home directory/, "a skills folder is what it really is");
  rmSync(join(home, ".claude", "skills"));
  rmSync(join(home, ".claude", "CLAUDE.md"));
  for (const link of [join(home, "innocent"), join(home, "etc-link"), join(home, "agents", "loop-home"), join(base, "outside-link-to-agents")]) rmSync(link);
});

test("outside the home directory only when the configuration says so — and never system folders or TDZ itself", () => {
  const { folderProblem } = places(true);
  // (on macOS the temp folder itself is in a system folder, /private; another disk is under /Volumes there)
  const otherDisk = process.platform === "darwin" ? "/Volumes/tdz-test-no-such-disk" : join(base, "Volumes", "disk");
  assert.equal(folderProblem(join(otherDisk, "agents")), null);
  for (const system of ["/etc", "/usr/local/share", "/var/log", "/proc", "/dev", "/sys", "/bin", "/sbin", "/System/Library", "/Library", "/private/etc", "/ETC"]) assert.match(folderProblem(system)!, /system folder/, system);
  assert.match(folderProblem("/")!, /whole disk/);
  assert.match(folderProblem(home)!, /home directory itself/);
  assert.match(folderProblem(join(home, ".ssh"))!, /keys and credentials/);
  assert.match(folderProblem(data)!, /data folder/);
  assert.match(folderProblem(base)!, /above it/);
});

test("the CLIs' user-level places: strictly inside the home directory, away from keys, code and data", () => {
  const { cliPathProblem } = places(true); // being allowed outside is for roots and knowledge bases only
  for (const ok of [join(home, ".claude", "CLAUDE.md"), join(home, ".config", "opencode", "AGENTS.md"), join(home, ".codex", "agents.MD")]) assert.equal(cliPathProblem(ok, "instructions"), null, ok);
  for (const ok of [join(home, ".claude", "skills"), join(home, ".config", "opencode", "skill"), join(home, "dotfiles", "codex-skills"), join(home, ".codex", "Skills")]) assert.equal(cliPathProblem(ok, "skills"), null, ok);
  // Directly in the home directory, or a folder that is no skills folder: "~/.config" as skills would make ~/.config/gh/hosts.yml a "skill file".
  for (const [path, reason] of [[join(home, ".config"), /two folders below/], [join(home, "skills"), /two folders below/], [join(home, ".config", "gh"), /called "skills"/], [join(home, ".claude", "commands"), /called "skills"/]] as const) {
    assert.match(cliPathProblem(path, "skills") ?? "(allowed)", reason, path);
  }
  assert.match(cliPathProblem(join(home, "CLAUDE.md"), "instructions")!, /two folders below/);
  assert.match(cliPathProblem(join(home, ".claude", "settings.json"), "instructions")!, /markdown/);
  // …also when it only looks like one: a link called "skills" that leads to another program's folder
  mkdirSync(join(home, ".config", "gh"), { recursive: true });
  mkdirSync(join(home, "x"), { recursive: true });
  symlinkSync(join(home, ".config", "gh"), join(home, "x", "skills"));
  assert.match(cliPathProblem(join(home, "x", "skills"), "skills")!, /this one is really ~\/\.config\/gh/);
  rmSync(join(home, "x"), { recursive: true });
  // whatever they are called: outside home, among the keys, in TDZ's own code or data
  assert.match(cliPathProblem(home, "skills")!, /inside the home directory/);
  const refused: [string, RegExp][] = [
    [join(base, "Users"), /inside the home directory/],
    ["/etc/skills", /inside the home directory/],
    [join(base, "Volumes", "disk", "agents", "skills"), /inside the home directory/],
    [join(home, ".ssh", "skills"), /keys and credentials/],
    [join(home, ".aws", "x", "skills"), /keys and credentials/],
    [join(home, ".gnupg", "skills"), /keys and credentials/],
    [join(home, ".kube", "skills"), /keys and credentials/],
    [join(home, ".docker", "skills"), /keys and credentials/],
    [join(home, "library", "keychains", "skills"), /keys and credentials/],
    [join(repo, "server", "skills"), /TDZ's own folder/],
    [join(data, "skills"), /data folder/],
    ["~/.claude/skills", /absolute/],
  ];
  for (const [path, reason] of refused) {
    assert.match(cliPathProblem(path, "skills") ?? "(allowed)", reason, path);
    assert.match(cliPathProblem(join(path, "AGENTS.md"), "instructions") ?? "(allowed)", reason, path);
  }
});

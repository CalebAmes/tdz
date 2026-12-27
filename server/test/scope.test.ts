// The scope rule: what TDZ may read and write, and — mostly — what it may not, however the request is dressed up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_CONTEXT_SETTINGS } from "../../shared/api.ts";
import { createPlaces } from "../src/context/places.ts";
import { createScope } from "../src/context/scope.ts";
import type { Scope } from "../src/context/scope.ts";
import { ApiFailure } from "../src/errors.ts";
import { buildExampleHome, tempDir } from "./helpers.ts";

let base: string;
let home: string;
let root: string;
let library: string; // a stand-alone knowledge base
let roots: string[];
let scope: Scope;

const file = (path: string, content = "x\n") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
/** The reason a path is refused, or null when it is let in. Anything but a 400 is a test failure. */
const refused = (path: unknown, options?: { followLast?: boolean }): string | null => {
  try {
    scope.check(path, options);
    return null;
  } catch (err) {
    if (!(err instanceof ApiFailure) || err.status !== 400) throw err;
    assert.ok(err.reason && err.reason.length > 10, "a refusal says why");
    return err.reason;
  }
};
const allowed = (path: string) => {
  const reason = refused(path);
  assert.equal(reason, null, `${path} should be in scope: ${reason}`);
  return scope.check(path);
};

before(() => {
  base = tempDir();
  home = join(base, "home");
  root = buildExampleHome(home);
  library = join(home, "library");
  file(join(library, "book.md"));
  file(join(home, ".ssh", "id_rsa"), "PRIVATE KEY\n");
  roots = [root];
  const places = createPlaces({ home, tdzRoot: join(base, "tdz"), dataDir: join(base, "tdz", "data"), allowOutsideHome: false });
  scope = createScope({ settings: () => DEFAULT_CONTEXT_SETTINGS, roots: () => roots, standaloneKbs: () => [library], places, home });
});
after(() => rmSync(base, { recursive: true, force: true }));

test("rule 1: instruction files directly in a root or a folder below it", () => {
  assert.deepEqual(allowed(join(root, "AGENTS.md")).given, { kind: "instructions", container: root });
  assert.equal(allowed(join(root, "CLAUDE.md")).real, join(root, "AGENTS.md"), "the link is followed");
  allowed(join(root, "neon", "AGENTS.md"));
  allowed(join(root, "team", "sake", "CLAUDE.md"));
  allowed(join(root, "scratch", "AGENTS.md")); // not there yet: may be created
  allowed(join(root, "team", "new", "deeper", "CLAUDE.md"));
  file(join(root, "node_modules", "pkg", "AGENTS.md"));
  allowed(join(root, "node_modules", "pkg", "AGENTS.md")); // below a root is below a root
  rmSync(join(root, "node_modules"), { recursive: true });
  assert.match(refused(join(root, "scratch", "todo.txt"))!, /not something TDZ may touch/);
  assert.ok(refused(join(root, "README.md")));
  assert.ok(refused(join(root, "neon")));
  assert.ok(refused(root));
});

test("rule 2: a skill folder and anything inside it — not the skills folder itself", () => {
  assert.deepEqual(allowed(join(root, "skills", "deploy", "notes.md")).given, { kind: "skill", container: join(root, "skills", "deploy") });
  allowed(join(root, "skills", "deploy"));
  allowed(join(root, "skills", "deploy", "scripts", "run.sh"));
  allowed(join(root, "neon", "skills", "market", "SKILL.md"));
  allowed(join(root, "ramen", ".codex", "skills", "new", "SKILL.md"));
  const viaLink = allowed(join(root, ".claude", "skills", "deploy", "notes.md"));
  assert.equal(viaLink.real, join(root, "skills", "deploy", "notes.md"));
  assert.deepEqual(viaLink.actual, { kind: "skill", container: join(root, "skills", "deploy") });
  assert.ok(refused(join(root, "skills")));
  // A name directly in a skills folder is a (would-be) skill folder to the rule; the file API refuses to treat one as a file.
  assert.deepEqual(allowed(join(root, "skills", "README.md")).given, { kind: "skill", container: join(root, "skills", "README.md") });
  assert.ok(refused(join(root, ".claude", "settings.json")));
  assert.ok(refused(join(root, ".claude")));
});

test("rule 3: knowledge bases of agent folders, and registered stand-alone ones", () => {
  assert.deepEqual(allowed(join(root, "kb", "howto", "deploy.md")).given, { kind: "kb", container: join(root, "kb") });
  allowed(join(root, "kb"));
  allowed(join(root, "kb", "img", "diagram.png"));
  allowed(join(root, "neon", "kb", "new", "page.html"));
  assert.deepEqual(allowed(join(library, "book.md")).given, { kind: "kb", container: library });
  allowed(library);
  assert.ok(refused(join(home, "other-library", "book.md")));
  assert.ok(refused(join(home, "kb", "x.md")), "a kb folder of the home directory is nobody's");
});

test("rule 4: each CLI's global instructions file and global skills — nothing else in those folders", () => {
  assert.deepEqual(allowed(join(home, ".claude", "CLAUDE.md")).given, { kind: "global-instructions", container: join(home, ".claude") });
  assert.deepEqual(allowed(join(home, ".claude", "skills", "global-helper", "SKILL.md")).given, { kind: "global-skill", container: join(home, ".claude", "skills", "global-helper") });
  allowed(join(home, ".codex", "AGENTS.md")); // not there: still the place codex reads
  allowed(join(home, ".config", "opencode", "skill", "x", "SKILL.md"));
  assert.ok(refused(join(home, ".claude", "settings.json")));
  assert.ok(refused(join(home, ".claude", "AGENTS.md")));
  assert.ok(refused(join(home, ".claude", "projects", "x", "CLAUDE.md")));
  assert.ok(refused(join(home, ".config", "opencode", "opencode.json")));
});

test("paths that are not plain absolute paths are refused before anything is looked at", () => {
  for (const bad of [undefined, null, 7, ["/etc/passwd"], { path: root }, "", "AGENTS.md", "~/agents/AGENTS.md", "./AGENTS.md"]) assert.ok(refused(bad), JSON.stringify(bad));
  assert.match(refused(join(root, "AGENTS.md") + "\0.png")!, /NUL/);
  assert.match(refused(root + "/neon/../../.ssh/id_rsa")!, /plain/);
  assert.match(refused(root + "/kb/../../.ssh/id_rsa")!, /plain/);
  assert.ok(refused(root + "/./AGENTS.md"));
  assert.ok(refused(root + "//AGENTS.md"));
  assert.ok(refused(root + "/AGENTS.md/"));
  assert.match(refused(root + "/kb/" + "a/".repeat(3000) + "x.md")!, /too long/);
  assert.match(refused(join(root, "kb", "n".repeat(300) + ".md"))!, /too long/);
  allowed(join(root, "kb", "n".repeat(200) + ".md"));
  // deep but legal
  allowed(join(root, "kb", ...Array.from({ length: 60 }, (_, i) => `level-${i}`), "x.md"));
});

test("nothing outside: system files, the home directory, TDZ-unrelated folders", () => {
  for (const path of ["/etc/passwd", "/etc/AGENTS.md", "/AGENTS.md", "/", join(home, ".ssh", "id_rsa"), join(home, "AGENTS.md"), join(home, ".zshrc"), join(base, "AGENTS.md"), join(home, "skills", "x", "SKILL.md")]) {
    assert.ok(refused(path), path);
  }
});

test("a repository's .git is never in scope, whatever is named in it", () => {
  file(join(root, ".git", "config"));
  for (const path of [join(root, ".git", "AGENTS.md"), join(root, ".git", "skills", "hooks", "pre-commit"), join(root, ".git", "kb", "x.md"), join(root, "neon", ".GIT", "CLAUDE.md"), join(root, "kb", ".git", "config")]) {
    assert.ok(refused(path), path);
  }
  // …also when a link inside a knowledge base leads there
  symlinkSync("../.git", join(root, "kb", "repo"));
  assert.match(refused(join(root, "kb", "repo", "config"))!, /leads to/);
  rmSync(join(root, "kb", "repo"));
});

test("links that lead out are refused, with a reason that says where they lead", () => {
  const key = join(home, ".ssh", "id_rsa");
  // an instruction file that is a link to a private key
  symlinkSync(key, join(root, "ramen", "CLAUDE.md"));
  assert.match(refused(join(root, "ramen", "CLAUDE.md"))!, new RegExp(`leads to ${key}, which is outside`));
  // …but the link itself may be removed (the name is in scope; what it points to is not touched)
  assert.equal(refused(join(root, "ramen", "CLAUDE.md"), { followLast: false }), null);
  rmSync(join(root, "ramen", "CLAUDE.md"));

  // a skills folder that is a link to /etc
  symlinkSync("/etc", join(root, "ramen", "skills"));
  assert.match(refused(join(root, "ramen", "skills", "ssh", "ssh_config"))!, /leads to (\/private)?\/etc\/ssh\/ssh_config/);
  assert.ok(refused(join(root, "ramen", "skills", "new-skill", "SKILL.md")), "nor may anything be created through it");
  assert.ok(refused(join(root, "ramen", "skills", "ssh"), { followLast: false }));
  rmSync(join(root, "ramen", "skills"));

  // a kb folder that is a link to the home directory
  symlinkSync(home, join(root, "ramen", "kb"));
  assert.match(refused(join(root, "ramen", "kb", ".ssh", "id_rsa"))!, /leads to/);
  assert.ok(refused(join(root, "ramen", "kb", ".zshrc")));
  assert.ok(refused(join(root, "ramen", "kb")));
  // the root's own kb reached through it is still just the root's kb
  allowed(join(root, "ramen", "kb", "agents", "kb", "index.md"));
  rmSync(join(root, "ramen", "kb"));

  // harder to spot: a link inside an honest skill folder, to a file and to a folder
  symlinkSync(key, join(root, "skills", "deploy", "credentials"));
  symlinkSync("/etc", join(root, "skills", "deploy", "conf"));
  assert.ok(refused(join(root, "skills", "deploy", "credentials")));
  assert.ok(refused(join(root, "skills", "deploy", "conf", "hostname")));
  assert.ok(refused(join(root, "skills", "deploy", "conf", "new-file")));
  allowed(join(root, "skills", "deploy", "notes.md"));
  rmSync(join(root, "skills", "deploy", "credentials"));
  rmSync(join(root, "skills", "deploy", "conf"));

  // a link to a file that does not exist yet: saving would create it out there
  symlinkSync(join(home, "planted.md"), join(root, "scratch", "AGENTS.md"));
  assert.match(refused(join(root, "scratch", "AGENTS.md"))!, /leads to .*planted\.md/);
  rmSync(join(root, "scratch", "AGENTS.md"));

  // a loop
  symlinkSync("CLAUDE.md", join(root, "scratch", "AGENTS.md"));
  symlinkSync("AGENTS.md", join(root, "scratch", "CLAUDE.md"));
  assert.match(refused(join(root, "scratch", "AGENTS.md"))!, /links lead in a circle/);
  rmSync(join(root, "scratch", "AGENTS.md"));
  rmSync(join(root, "scratch", "CLAUDE.md"));

  // a file where a folder should be
  assert.match(refused(join(root, "AGENTS.md", "skills", "x", "SKILL.md"))!, /a file is where one of its folders should be/);
});

test("links that stay inside are fine: to the folder above, to another agent's skill, to the root's knowledge base", () => {
  symlinkSync("../AGENTS.md", join(root, "ramen", "CLAUDE.md"));
  assert.equal(allowed(join(root, "ramen", "CLAUDE.md")).real, join(root, "AGENTS.md"));
  mkdirSync(join(root, "ramen", "skills"));
  symlinkSync("../../skills/review", join(root, "ramen", "skills", "review"));
  assert.equal(allowed(join(root, "ramen", "skills", "review", "SKILL.md")).real, join(root, "skills", "review", "SKILL.md"));
  symlinkSync("../kb", join(root, "ramen", "kb"));
  assert.equal(allowed(join(root, "ramen", "kb", "index.md")).real, join(root, "kb", "index.md"));
  // a global skill that is a link into the repo (a common way to share skills)
  symlinkSync(join(root, "skills", "review"), join(home, ".claude", "skills", "review"));
  assert.equal(allowed(join(home, ".claude", "skills", "review", "SKILL.md")).real, join(root, "skills", "review", "SKILL.md"));
  // …and one that leads elsewhere
  file(join(home, "dotfiles", "skills", "secret", "SKILL.md"));
  symlinkSync(join(home, "dotfiles", "skills", "secret"), join(home, ".claude", "skills", "secret"));
  assert.ok(refused(join(home, ".claude", "skills", "secret", "SKILL.md")));
  for (const path of [join(root, "ramen", "CLAUDE.md"), join(root, "ramen", "skills"), join(root, "ramen", "kb"), join(home, ".claude", "skills", "review"), join(home, ".claude", "skills", "secret"), join(home, "dotfiles")]) rmSync(path, { recursive: true });
});

test("spelling: another case of a folder is another folder to the rule; names compare as the person's disk does", () => {
  // Whatever the disk thinks, a path that does not spell the root as registered is refused.
  assert.ok(refused(join(home, "AGENTS", "AGENTS.md")) || home !== home.toLowerCase());
  assert.ok(refused(join(home.toUpperCase(), "agents", "AGENTS.md")));
  // An instruction file spelled differently is the same file on the person's Mac; here it is simply a name that may be created.
  assert.deepEqual(allowed(join(root, "neon", "claude.md")).given, { kind: "instructions", container: join(root, "neon") });
  assert.deepEqual(allowed(join(root, "KB", "x.md")).given, { kind: "kb", container: join(root, "KB") });
});

test("a root that is reached through a link works under the name it was registered by — and only that one", () => {
  symlinkSync("agents", join(home, "agents-link"));
  assert.ok(refused(join(home, "agents-link", "AGENTS.md")), "not a registered spelling");
  roots = [join(home, "agents-link")];
  const through = allowed(join(home, "agents-link", "neon", "CLAUDE.md"));
  assert.equal(through.real, join(root, "neon", "AGENTS.md"));
  allowed(join(home, "agents-link", "kb", "index.md"));
  assert.ok(refused(join(root, "AGENTS.md")), "the real spelling is not registered now");
  // links out of a linked root are still links out
  symlinkSync(join(home, ".ssh", "id_rsa"), join(root, "ramen", "CLAUDE.md"));
  assert.ok(refused(join(home, "agents-link", "ramen", "CLAUDE.md")));
  rmSync(join(root, "ramen", "CLAUDE.md"));
  rmSync(join(home, "agents-link"));
  roots = [root];
});

test("the walk-up chain above a root: only while the folders have context, and it stops before the home directory", () => {
  // ~/work/projects/app is the root; ~/work/projects has instructions, ~/work has a skill, ~ has instructions — and so has the folder above ~.
  const app = join(home, "work", "projects", "app");
  file(join(app, "AGENTS.md"));
  file(join(home, "work", "projects", "CLAUDE.md"));
  file(join(home, "work", "skills", "shared", "SKILL.md"));
  file(join(home, "AGENTS.md"));
  file(join(home, "skills", "mine", "SKILL.md"));
  file(join(base, "AGENTS.md"));
  roots = [app];
  assert.deepEqual(scope.reader().chainAbove(app), [join(home, "work", "projects"), join(home, "work")], "home has context too, and is still not a level");
  allowed(join(home, "work", "projects", "CLAUDE.md"));
  allowed(join(home, "work", "projects", "AGENTS.md")); // a free name in a chain folder
  allowed(join(home, "work", "skills", "shared", "SKILL.md"));
  allowed(join(home, "work", "kb", "x.md"));
  // Nothing directly in the home directory comes into scope through a walk-up: not its instruction
  // files, not its skills, not a kb folder — and so none of its dot-folders either.
  for (const path of [join(home, "AGENTS.md"), join(home, "CLAUDE.md"), join(home, "skills", "mine", "SKILL.md"), join(home, "kb", "x.md"), join(home, ".ssh", "id_rsa"), join(base, "AGENTS.md")]) assert.ok(refused(path), path);
  assert.ok(refused(join(home, "work", "other", "AGENTS.md")), "beside the chain, not on it");
  assert.equal(scope.reader().isContextFolder(join(home, "work")), true);
  assert.equal(scope.reader().isContextFolder(join(home, "work", "other")), false);
  assert.equal(scope.reader().isContextFolder(home), false);

  // a gap stops the walk: without the skill, ~/work has no context
  rmSync(join(home, "work", "skills"), { recursive: true });
  assert.deepEqual(scope.reader().chainAbove(app), [join(home, "work", "projects")]);
  assert.ok(refused(join(home, "work", "AGENTS.md")));

  // a root directly in the home directory has nothing above it, whatever the home directory holds
  roots = [root];
  assert.deepEqual(scope.reader().chainAbove(root), []);
  assert.ok(refused(join(home, "AGENTS.md")));
  for (const path of [join(home, "work"), join(home, "AGENTS.md"), join(home, "skills"), join(base, "AGENTS.md")]) rmSync(path, { recursive: true });
});

test("a root outside the home directory: the chain goes up while there is context, but never to the top of the disk", () => {
  const outside = join(base, "srv", "team", "agents");
  file(join(outside, "AGENTS.md"));
  file(join(base, "srv", "team", "AGENTS.md"));
  roots = [outside];
  assert.deepEqual(scope.reader().chainAbove(outside), [join(base, "srv", "team")]);
  allowed(join(base, "srv", "team", "AGENTS.md"));
  assert.ok(refused(join(base, "srv", "AGENTS.md")));
  assert.ok(refused("/AGENTS.md"));
  rmSync(join(base, "srv"), { recursive: true });
  roots = [root];
});

test("a global instructions file that is a link must lead somewhere in scope; a CLI folder that is itself a link is followed", () => {
  const claude = join(home, ".claude", "CLAUDE.md");
  rmSync(claude);
  symlinkSync(join(home, ".ssh", "id_rsa"), claude);
  assert.ok(refused(claude));
  rmSync(claude);
  symlinkSync(join(root, "AGENTS.md"), claude); // "my global instructions are my repo's root instructions"
  assert.equal(allowed(claude).real, join(root, "AGENTS.md"));
  rmSync(claude);
  file(claude, "# Global\n");
  // ~/.codex as a link into a dotfiles folder: the folder is where codex reads, so its AGENTS.md is codex's
  file(join(home, "dotfiles", "codex", "AGENTS.md"));
  symlinkSync(join(home, "dotfiles", "codex"), join(home, ".codex"));
  assert.equal(allowed(join(home, ".codex", "AGENTS.md")).real, join(home, "dotfiles", "codex", "AGENTS.md"));
  allowed(join(home, ".codex", "skills", "x", "SKILL.md"));
  assert.ok(refused(join(home, ".codex", "config.toml")));
  rmSync(join(home, ".codex"));
  rmSync(join(home, "dotfiles"), { recursive: true });
});

test("a CLI's place that has come to lead somewhere it may not is no longer an anchor", () => {
  // ~/.codex replaced by a link to ~/.ssh: "codex's global instructions" would be a file among the keys
  symlinkSync(join(home, ".ssh"), join(home, ".codex"));
  file(join(home, ".ssh", "AGENTS.md"), "not instructions\n");
  assert.ok(refused(join(home, ".codex", "AGENTS.md")));
  assert.ok(refused(join(home, ".codex", "skills", "x", "SKILL.md")));
  rmSync(join(home, ".codex"));
  rmSync(join(home, ".ssh", "AGENTS.md"));
  // …or out of the home directory altogether
  symlinkSync("/etc", join(home, ".codex"));
  assert.ok(refused(join(home, ".codex", "AGENTS.md")));
  assert.ok(refused(join(home, ".codex", "skills", "ssh", "ssh_config")));
  rmSync(join(home, ".codex"));
  allowed(join(home, ".codex", "AGENTS.md"));
});

test("CLI places from settings saved by an earlier, laxer version are not anchors either", () => {
  // "~/.config" as codex's skills folder: every program's settings two levels down would be "skill files"
  file(join(home, ".config", "gh", "hosts.yml"), "oauth_token: gho_SECRET\n");
  const lax = { ...DEFAULT_CONTEXT_SETTINGS, clis: { ...DEFAULT_CONTEXT_SETTINGS.clis, codex: { instructions: "~/AGENTS.md", skills: "~/.config" } } };
  const places = createPlaces({ home, tdzRoot: join(base, "tdz"), dataDir: join(base, "tdz", "data"), allowOutsideHome: false });
  const laxScope = createScope({ settings: () => lax, roots: () => roots, standaloneKbs: () => [], places, home });
  for (const path of [join(home, ".config", "gh", "hosts.yml"), join(home, ".config", "gh"), join(home, "AGENTS.md")]) {
    assert.throws(() => laxScope.check(path), (err: unknown) => err instanceof ApiFailure && err.status === 400 && /not something TDZ may touch/.test(err.reason ?? ""), path);
  }
  // the other CLIs' places are unaffected
  assert.equal(laxScope.check(join(home, ".claude", "CLAUDE.md")).given.kind, "global-instructions");
  rmSync(join(home, ".config"), { recursive: true });
});

test("the reader answers for real paths as the check does", () => {
  const reader = scope.reader();
  assert.equal(reader.inScope(join(root, "AGENTS.md")), true);
  assert.equal(reader.inScope(join(root, "skills", "deploy")), true);
  assert.equal(reader.inScope(join(home, ".ssh", "id_rsa")), false);
  assert.equal(reader.inScope(home), false);
  assert.equal(reader.isContextFolder(join(root, "team")), true);
  assert.equal(reader.isContextFolder(home), false);
});

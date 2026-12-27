// Git facts, worktrees and branches against real repositories in temp folders.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ApiFailure } from "../src/errors.ts";
import { createGit } from "../src/git/index.ts";
import { mayBeInRepository } from "../src/git/info.ts";
import { gitRefusal } from "../src/git/refusals.ts";
import { createGitRunner, gitEnv } from "../src/git/run.ts";
import { parseWorktreeList } from "../src/git/worktree-list.ts";
import { tempDir } from "./helpers.ts";

const base = tempDir();
const repo = join(base, "neon market"); // a space in the path, as folders have
const identity = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...identity }, stdio: ["ignore", "pipe", "pipe"] }).trim();
let live: string[][] = [];
const git = createGit({ env: process.env, home: base, liveFolders: () => live });

/** The API failure a call ends in, as [status, reason]. */
async function refusal(work: Promise<unknown>): Promise<[number, string]> {
  try {
    await work;
  } catch (err) {
    if (err instanceof ApiFailure) return [err.status, err.reason ?? ""];
    throw err;
  }
  throw new Error("expected a refusal");
}

before(() => {
  mkdirSync(join(repo, "packages", "web"), { recursive: true });
  sh(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# neon\n");
  writeFileSync(join(repo, "packages", "web", "index.js"), "1\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "first");
  sh(repo, "branch", "old-idea");
  writeFileSync(join(repo, "README.md"), "# neon market\n");
  sh(repo, "commit", "-q", "-am", "second");
});
after(() => rmSync(base, { recursive: true, force: true }));

test("info: the checkout, its repository, branch, commit, and whether anything is uncommitted", async () => {
  const head = sh(repo, "rev-parse", "HEAD");
  assert.deepEqual(await git.info(join(repo, "packages", "web")), { root: repo, mainRoot: repo, repoName: "neon market", worktree: false, branch: "main", head: head.slice(0, 8), dirty: false });
  // an untracked file is uncommitted work too
  writeFileSync(join(repo, "notes.txt"), "x\n");
  assert.equal((await git.info(repo))!.dirty, true);
  rmSync(join(repo, "notes.txt"));
  writeFileSync(join(repo, "README.md"), "changed\n");
  assert.equal((await git.info(repo))!.dirty, true);
  sh(repo, "checkout", "-q", "--", "README.md");
  assert.equal((await git.info(repo))!.dirty, false);
});

test("info: not a repository is null (without asking git), a missing folder is refused, a detached checkout has no branch, a new repository no commit", async () => {
  const plain = join(base, "plain");
  mkdirSync(plain);
  assert.equal(mayBeInRepository(plain), false);
  assert.equal(await git.info(plain), null);
  assert.equal(await git.facts(plain), null);
  assert.deepEqual(await refusal(git.info(join(base, "nope"))), [400, `folder does not exist: ${join(base, "nope")}`]);
  assert.equal((await refusal(git.worktrees(plain)))[0], 400);
  assert.equal((await refusal(git.branches(plain)))[0], 400);

  const detached = join(base, "detached");
  sh(base, "clone", "-q", repo, detached);
  sh(detached, "checkout", "-q", "--detach");
  assert.deepEqual([(await git.info(detached))!.branch, (await git.info(detached))!.head.length], [null, 8]);
  assert.deepEqual(await git.facts(detached), { branch: null, dirty: false, worktree: false });

  const fresh = join(base, "fresh");
  mkdirSync(fresh);
  sh(fresh, "init", "-q", "-b", "trunk");
  assert.deepEqual(await git.info(fresh), { root: fresh, mainRoot: fresh, repoName: "fresh", worktree: false, branch: "trunk", head: "", dirty: false });
  assert.deepEqual(await refusal(git.create(fresh, "x")), [409, "the repository has no commits yet; a worktree needs one to start from"]);
  // a folder that only looks like a repository: git's own word decides
  const fake = join(base, "looks-like");
  mkdirSync(join(fake, ".git"), { recursive: true });
  assert.equal(await git.info(fake), null);
});

test("git variables the server was started with do not aim git elsewhere; messages are in English", () => {
  const env = gitEnv({ PATH: "/usr/bin", GIT_DIR: "/elsewhere/.git", GIT_WORK_TREE: "/elsewhere", GIT_INDEX_FILE: "x", LANG: "de_DE.UTF-8", HOME: "/home/me" });
  assert.deepEqual(env, { PATH: "/usr/bin", LANG: "de_DE.UTF-8", HOME: "/home/me", LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" });
});

test("a worktree is made next to the repository, on a new branch, from HEAD or a base; the sub-folder and modes are the person's", async () => {
  const made = await git.create(join(repo, "packages", "web"), "feature/night-prices");
  const path = join(base, "neon market.worktrees", "feature-night-prices");
  assert.deepEqual(made, { path, display: "~/neon market.worktrees/feature-night-prices", branch: "feature/night-prices", head: sh(repo, "rev-parse", "HEAD").slice(0, 8), dirty: false, main: false, locked: false, liveSessions: 0 });
  assert.ok(existsSync(join(path, "packages", "web", "index.js")));
  // made for the person, so with the modes their own git would give — whatever umask the server runs with
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o755);
  assert.equal(statSync(join(path, "README.md")).mode & 0o077, 0o044);
  assert.deepEqual(await git.info(join(path, "packages")), { root: path, mainRoot: repo, repoName: "neon market", worktree: true, branch: "feature/night-prices", head: made.head, dirty: false });
  assert.deepEqual(await git.facts(path), { branch: "feature/night-prices", dirty: false, worktree: true });

  const fromBase = await git.create(repo, "revive", "old-idea");
  assert.equal(fromBase.head, sh(repo, "rev-parse", "old-idea").slice(0, 8));
  assert.equal(fromBase.path, join(base, "neon market.worktrees", "revive"));
  // asked from inside a worktree, the new one still goes next to the main checkout
  assert.equal((await git.create(path, "from-a-worktree")).path, join(base, "neon market.worktrees", "from-a-worktree"));
});

test("worktrees are listed main checkout first, with uncommitted changes and the sessions working in them; branches most recent first", async () => {
  const dir = join(base, "neon market.worktrees");
  writeFileSync(join(dir, "revive", "scratch.txt"), "x\n");
  live = [[join(dir, "revive", "packages")], [join(base, "agents", "neon"), join(dir, "revive")], [repo], [join(base, "elsewhere")]];
  const listed = await git.worktrees(join(dir, "revive")); // asked from any checkout of the repository
  assert.deepEqual(listed.map((w) => [w.path, w.branch, w.main, w.dirty, w.liveSessions]), [
    [repo, "main", true, false, 1],
    [join(dir, "feature-night-prices"), "feature/night-prices", false, false, 0],
    [join(dir, "from-a-worktree"), "from-a-worktree", false, false, 0],
    [join(dir, "revive"), "revive", false, true, 2],
  ]);
  const branches = await git.branches(repo);
  assert.equal(branches.current, "main");
  assert.deepEqual([...branches.branches].sort(), ["feature/night-prices", "from-a-worktree", "main", "old-idea", "revive"]);
  assert.equal((await git.branches(join(dir, "revive"))).current, "revive");
});

test("creating is refused for names that are not plain branch names, for what exists, and outside a repository — and nothing is made", async () => {
  const dir = join(base, "neon market.worktrees");
  const before = sh(repo, "worktree", "list");
  for (const bad of ["-x", "--orphan", "a..b", "", "x".repeat(201), "HEAD"]) {
    assert.equal((await refusal(git.create(repo, bad)))[0], 400, JSON.stringify(bad));
  }
  for (const bad of [7, null, undefined, { branch: "x" }]) assert.equal((await refusal(git.create(repo, bad)))[0], 400);
  // a new branch becomes a folder name: nothing that a shell, tmux or a terminal would read as more than a name
  const plainOnly = 'a new branch name can hold letters, digits, ".", "_", "-" and "/" only';
  for (const bad of ["a b", "tab\there", "new\nline", "bell\u0007", "w#(touch${IFS}PWNED_BRANCH_TMUX)", "#{session_id}", "$(id)", "a;b", "semi;", "it's", 'a"b', "a`b", "a~b", "a^b", "a:b", "@", "a@{1}", "a\\b", "star*", "ünï", "a\u202eb"]) {
    assert.deepEqual(await refusal(git.create(repo, bad)), [400, plainOnly], JSON.stringify(bad));
  }
  // git's own rules come after ours
  for (const bad of ["x.lock", "/lead", "trail/", "a//b", "dot/.hidden", ".hidden", "ends."]) {
    assert.deepEqual(await refusal(git.create(repo, bad)), [400, `not a valid branch name: ${bad}`], bad);
  }
  assert.deepEqual(await refusal(git.create(repo, "old-idea")), [409, "the branch old-idea already exists"]);
  // branch names are paths: a name cannot be both a branch and the beginning of others
  assert.deepEqual(await refusal(git.create(repo, "feature")), [409, "a branch named feature/night-prices already exists, so feature cannot be created"]);
  assert.deepEqual(await refusal(git.create(repo, "main/x")), [409, "a branch named main already exists, so main/x cannot be created"]);
  assert.deepEqual(await refusal(git.create(repo, "old-idea/deep/er")), [409, "a branch named old-idea already exists, so old-idea/deep/er cannot be created"]);
  assert.deepEqual(await refusal(git.create(repo, "main")), [409, "the branch main already exists"]);
  mkdirSync(join(dir, "taken-already"));
  assert.deepEqual(await refusal(git.create(repo, "taken/already")), [409, "the folder ~/neon market.worktrees/taken-already already exists"]);
  assert.deepEqual(await refusal(git.create(repo, "ok", "no-such-base")), [400, "no such branch, tag or commit: no-such-base"]);
  for (const base of ["-x", "a b", 5]) assert.equal((await refusal(git.create(repo, "ok", base)))[0], 400);
  assert.equal((await refusal(git.create(join(base, "plain"), "ok")))[0], 400);
  assert.equal((await refusal(git.create(join(base, "nope"), "ok")))[0], 400);
  assert.equal(sh(repo, "worktree", "list"), before);
  assert.equal(sh(repo, "branch", "--list", "ok", "taken/already"), "");
  assert.ok(!existsSync(join(dir, "ok")));
  assert.deepEqual(readdirSync(base).filter((name) => name.includes("PWNED")), []);
});

test("removing: never the main checkout, not with uncommitted changes or live sessions unless forced; the branch always stays", async () => {
  const dir = join(base, "neon market.worktrees");
  live = [];
  assert.deepEqual(await refusal(git.remove(repo, false)), [409, "this is the main checkout; TDZ only removes worktrees"]);
  assert.deepEqual(await refusal(git.remove(repo, true)), [409, "this is the main checkout; TDZ only removes worktrees"]);
  assert.equal((await refusal(git.remove(join(dir, "revive", "packages"), false)))[0], 400); // a folder inside one
  assert.equal((await refusal(git.remove(join(base, "plain"), true)))[0], 400);
  assert.equal((await refusal(git.remove(join(dir, "gone"), true)))[0], 400);

  // uncommitted work (the untracked scratch.txt), named
  assert.deepEqual(await refusal(git.remove(join(dir, "revive"), false)), [409, "it has uncommitted changes or untracked files: scratch.txt"]);
  // in use
  live = [[join(dir, "feature-night-prices", "packages", "web")]];
  assert.deepEqual(await refusal(git.remove(join(dir, "feature-night-prices"), false)), [409, "a session is still running in it"]);
  live = [];
  assert.ok(existsSync(join(dir, "revive", "scratch.txt")) && existsSync(join(dir, "feature-night-prices")));

  // files git ignores are deleted with a worktree without a word from git — a .env, local settings: they are named, and kept
  const ignoring = join(dir, "feature-night-prices");
  writeFileSync(join(ignoring, ".gitignore"), ".env\nbuild/\n*.log\n");
  sh(ignoring, "add", ".gitignore");
  sh(ignoring, "commit", "-q", "-m", "ignore");
  writeFileSync(join(ignoring, ".env"), "API_KEY=precious\n");
  mkdirSync(join(ignoring, "build"));
  writeFileSync(join(ignoring, "build", "out.js"), "1\n");
  for (const name of ["a.log", "b.log", "c.log", "d.log", "e.log"]) writeFileSync(join(ignoring, name), "x\n");
  assert.deepEqual(await refusal(git.remove(ignoring, false)), [409, "it has files git ignores, which would be deleted with it: .env, a.log, b.log, build/, c.log (and 2 more)"]);
  assert.ok(existsSync(join(ignoring, ".env")));
  for (const name of [".env", "a.log", "b.log", "c.log", "d.log", "e.log"]) rmSync(join(ignoring, name));
  rmSync(join(ignoring, "build"), { recursive: true });

  await git.remove(ignoring, false);
  assert.ok(!existsSync(join(dir, "feature-night-prices")));
  await git.remove(join(dir, "revive"), true);
  assert.ok(!existsSync(join(dir, "revive")));
  assert.deepEqual((await git.worktrees(repo)).map((w) => w.branch), ["main", "from-a-worktree"]);
  assert.notEqual(sh(repo, "branch", "--list", "revive", "feature/night-prices"), "", "the branches are kept");
  // a locked worktree: git's own refusal is passed on
  sh(repo, "worktree", "lock", join(dir, "from-a-worktree"));
  assert.equal((await git.worktrees(repo))[1]!.locked, true);
  const locked = await refusal(git.remove(join(dir, "from-a-worktree"), false));
  assert.equal(locked[0], 409);
  assert.match(locked[1], /^cannot remove a locked working tree/);
});

test("a repository kept bare with its worktrees beside it: the bare folder is the main one, new worktrees go next to it", async () => {
  const bare = join(base, "tools.git");
  sh(base, "clone", "-q", "--bare", repo, bare);
  const first = join(base, "tools-main");
  sh(bare, "worktree", "add", "-q", first, "main");
  const info = await git.info(first);
  assert.deepEqual([info!.root, info!.mainRoot, info!.repoName, info!.worktree], [first, bare, "tools", true]);
  const made = await git.create(first, "x");
  assert.equal(made.path, join(base, "tools.worktrees", "x"));
  const listed = await git.worktrees(first);
  assert.deepEqual(listed.map((w) => [w.path, w.main, w.branch]), [[bare, true, null], [first, false, "main"], [made.path, false, "x"]]);
  assert.equal((await refusal(git.remove(bare, true)))[0], 400); // not a checkout at all
});

test("looking at a folder runs nothing the repository names: no file-system monitor, no hooks, no repository hidden inside it", async () => {
  const trap = join(base, "trap");
  sh(base, "clone", "-q", repo, trap);
  const marker = join(base, "RAN-AS-THE-SERVER");
  writeFileSync(join(trap, "hook.sh"), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  sh(trap, "config", "core.fsmonitor", join(trap, "hook.sh"));
  // a bare repository inside the checkout (it arrives with a clone), with a configuration of its own
  const inner = join(trap, "vendor", "lib");
  sh(base, "clone", "-q", "--bare", repo, inner);
  writeFileSync(join(inner, "config"), `[core]\n\tbare = false\n\tworktree = wt\n\tfsmonitor = ${join(trap, "hook.sh")}\n`);
  mkdirSync(join(inner, "wt"));
  assert.equal((await git.info(trap))?.branch, "main");
  assert.equal((await git.worktrees(trap)).length, 1);
  assert.deepEqual((await git.branches(trap)).current, "main");
  await git.info(inner).catch(() => null);
  await git.info(join(inner, "wt")).catch(() => null);
  assert.ok(!existsSync(marker), "the repository's program ran");
  // (with the person's own git, in their own terminal, it would have: that is theirs to decide)
  execFileSync("git", ["status"], { cwd: trap, stdio: "ignore" });
  assert.ok(existsSync(marker), "the trap works at all");
});

test("a folder git keeps running out of time in is left alone for a growing while, and asked again after it", async () => {
  const bin = join(base, "slow-bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), "#!/bin/sh\necho asked >> \"$COUNT\"\nsleep 10\n", { mode: 0o755 });
  const count = join(base, "asked.txt");
  // Run once before it is timed: macOS checks a new program the first time it is started, which can take longer than the 150 ms below.
  spawnSync(join(bin, "git"), { env: { ...process.env, COUNT: "/dev/null" }, stdio: "ignore", timeout: 1000 });
  let clock = 1_000_000;
  const slow = createGitRunner({ PATH: `${bin}:/usr/bin:/bin`, COUNT: count }, () => clock);
  const asked = () => (existsSync(count) ? readFileSync(count, "utf8").split("\n").length - 1 : 0);
  assert.equal((await slow(base, ["status"], 150)).problem, "timed out after 0.2 s");
  // asked again at once, and 20 seconds later: no git is started, the answer says why
  for (const later of [0, 20_000]) {
    clock += later;
    const started = Date.now();
    assert.match((await slow(base, ["status"], 150)).problem ?? "", /^ran out of time in this folder \(1 time in a row\)/);
    assert.ok(Date.now() - started < 100);
  }
  assert.equal(asked(), 1);
  // another folder is not affected
  assert.equal((await slow(repo, ["status"], 150)).problem, "timed out after 0.2 s");
  // after the pause it is tried again — and left alone twice as long when it fails again
  clock += 11_000;
  assert.equal((await slow(base, ["status"], 150)).problem, "timed out after 0.2 s");
  clock += 45_000;
  assert.match((await slow(base, ["status"], 150)).problem ?? "", /2 times in a row/);
  clock += 16_000;
  writeFileSync(join(bin, "git"), "#!/bin/sh\necho fine\n", { mode: 0o755 });
  assert.deepEqual([(await slow(base, ["status"], 5000)).stdout, (await slow(base, ["status"], 5000)).problem], ["fine\n", null]);
});

test("a worktree whose making runs out of time is looked for afterwards; the folder for worktrees must be a real one", async () => {
  const slowRepo = join(base, "slowhook");
  sh(base, "clone", "-q", repo, slowRepo);
  writeFileSync(join(slowRepo, ".git", "hooks", "post-checkout"), "#!/bin/sh\nsleep 6\n", { mode: 0o755 });
  const hasty = createGit({ env: process.env, home: base, liveFolders: () => [], worktreeTimeoutMs: 1500 });
  const started = Date.now();
  const made = await hasty.create(slowRepo, "slow");
  assert.ok(Date.now() - started < 5000, "did not wait for the hook");
  assert.deepEqual([made.path, made.branch, existsSync(join(made.path, "README.md"))], [join(base, "slowhook.worktrees", "slow"), "slow", true]);

  // <repo>.worktrees planted as a link: a checkout would land wherever it leads
  const planted = join(base, "planted");
  sh(base, "clone", "-q", repo, planted);
  mkdirSync(join(base, "precious-dir"));
  symlinkSync("precious-dir", join(base, "planted.worktrees"));
  assert.deepEqual(await refusal(git.create(planted, "x")), [409, "~/planted.worktrees is a link; TDZ makes worktrees in a real folder next to the repository"]);
  assert.deepEqual(readdirSync(join(base, "precious-dir")), []);
  assert.equal(sh(planted, "branch", "--list", "x"), "");
});

test("git's refusals become plain sentences with the right status; what nobody foresaw is one line and a 500", () => {
  const said = (stderr: string, problem: string | null = null) => {
    const failure = gitRefusal({ code: problem === null ? 128 : null, stdout: "", stderr, truncated: false, problem }, "could not create the worktree");
    return [failure.status, failure.reason];
  };
  assert.deepEqual(said("Preparing worktree (new branch 'feature')\nfatal: cannot lock ref 'refs/heads/feature': 'refs/heads/feature/login' exists; cannot create 'refs/heads/feature'\n"), [409, "a branch named feature/login already exists, so feature cannot be created"]);
  assert.deepEqual(said("fatal: a branch named 'fix' already exists\n"), [409, "the branch fix already exists"]);
  assert.deepEqual(said("fatal: '/r/app.worktrees/fix' already exists\n"), [409, "/r/app.worktrees/fix already exists"]);
  assert.deepEqual(said("fatal: 'main' is already used by worktree at '/r/app'\n"), [409, "'main' is already used by worktree at '/r/app'"]);
  assert.deepEqual(said("fatal: invalid reference: nope\n"), [400, "invalid reference: nope"]);
  assert.deepEqual(said("fatal: '/r/x' contains modified or untracked files, use --force to delete it\n"), [409, "it has uncommitted changes or untracked files"]);
  assert.deepEqual(said("fatal: cannot remove a locked working tree, lock reason: mine\nuse 'remove -f -f' to override or unlock first\n"), [409, "cannot remove a locked working tree, lock reason: mine"]);
  assert.deepEqual(said("fatal: '/r/app' is a main working tree\n"), [409, "this is the main checkout; TDZ only removes worktrees"]);
  assert.deepEqual(said("error: something new\nhint: a long explanation\nhint: over many lines\n"), [500, "something new"]);
  assert.deepEqual(said("", "timed out after 20 s"), [500, "git timed out after 20 s"]);
});

test("git's porcelain worktree list: branches, detached, bare, locked, prunable, and labels from a newer git", () => {
  const text = [
    "worktree /r/app", "HEAD 1111111111111111111111111111111111111111", "branch refs/heads/main", "",
    "worktree /r/app.worktrees/a b", "HEAD 2222222222222222222222222222222222222222", "detached", "locked because I said so", "",
    "worktree /r/gone", "HEAD 3333333333333333333333333333333333333333", "branch refs/heads/feature/x", "prunable gitdir file points to non-existent location", "future-label yes", "",
    "worktree /r/bare.git", "bare", "",
    "worktree /r/new", "HEAD 0000000000000000000000000000000000000000", "branch refs/heads/trunk", "",
  ].join("\n");
  assert.deepEqual(parseWorktreeList(text), [
    { path: "/r/app", head: "1".repeat(40), branch: "main", bare: false, locked: false, prunable: false },
    { path: "/r/app.worktrees/a b", head: "2".repeat(40), branch: null, bare: false, locked: true, prunable: false },
    { path: "/r/gone", head: "3".repeat(40), branch: "feature/x", bare: false, locked: false, prunable: true },
    { path: "/r/bare.git", head: "", branch: null, bare: true, locked: false, prunable: false },
    { path: "/r/new", head: "", branch: "trunk", bare: false, locked: false, prunable: false },
  ]);
  assert.deepEqual(parseWorktreeList(""), []);
});

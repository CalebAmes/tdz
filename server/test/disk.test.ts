// The rules for touching the person's files: real paths, atomic saves that keep modes, ordinary modes for new things, the trash.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyTree, createFile, createTrash, DiskRefusal, locationOf, makeDirs, moveAnywhere, realPathOf, writeFileAtomic } from "../src/disk.ts";
import { tempDir } from "./helpers.ts";

let dir: string;
const mode = (path: string) => statSync(path).mode & 0o777;

before(() => {
  dir = tempDir();
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("realPathOf follows links, also for what does not exist yet — and a dangling link to where it would write", () => {
  mkdirSync(join(dir, "real", "sub"), { recursive: true });
  writeFileSync(join(dir, "real", "file.md"), "x");
  symlinkSync("real", join(dir, "alias"));
  symlinkSync("file.md", join(dir, "real", "link.md"));
  symlinkSync("../elsewhere/new.md", join(dir, "real", "dangling.md"));
  symlinkSync("loop-b", join(dir, "loop-a"));
  symlinkSync("loop-a", join(dir, "loop-b"));
  assert.equal(realPathOf(join(dir, "alias", "link.md")), join(dir, "real", "file.md"));
  assert.equal(realPathOf(join(dir, "alias", "sub", "not", "yet.md")), join(dir, "real", "sub", "not", "yet.md"));
  assert.equal(realPathOf(join(dir, "alias", "dangling.md")), join(dir, "elsewhere", "new.md"), "writing to the link would create that file");
  assert.throws(() => realPathOf(join(dir, "loop-a")));
  assert.throws(() => realPathOf(join(dir, "loop-a", "x")));
  assert.throws(() => realPathOf(join(dir, "real", "file.md", "below-a-file")));
  assert.equal(locationOf(join(dir, "alias", "link.md")), join(dir, "real", "link.md"), "the folder resolved, the name kept");
});

test("an atomic save keeps the file's permissions and leaves no temp file; new files are 0644 and new folders 0755 whatever the umask", () => {
  const old = process.umask(0o077); // as the server runs
  try {
    const script = join(dir, "run.sh");
    writeFileSync(script, "#!/bin/sh\n");
    chmodSync(script, 0o750);
    writeFileAtomic(script, "#!/bin/sh\necho hi\n");
    assert.equal(mode(script), 0o750);
    assert.equal(readFileSync(script, "utf8"), "#!/bin/sh\necho hi\n");
    const secret = join(dir, "private.md");
    writeFileSync(secret, "x", { mode: 0o600 });
    writeFileAtomic(secret, "y");
    assert.equal(mode(secret), 0o600, "a private file stays private");

    writeFileAtomic(join(dir, "fresh.md"), "new");
    assert.equal(mode(join(dir, "fresh.md")), 0o644);
    makeDirs(join(dir, "a", "b", "c"));
    for (const made of ["a", "a/b", "a/b/c"]) assert.equal(mode(join(dir, made)), 0o755, made);
    chmodSync(join(dir, "a"), 0o700);
    makeDirs(join(dir, "a", "b", "d"));
    assert.equal(mode(join(dir, "a")), 0o700, "an existing folder is left as it is");
    createFile(join(dir, "a", "made.md"), "text");
    assert.equal(mode(join(dir, "a", "made.md")), 0o644);
    assert.throws(() => createFile(join(dir, "a", "made.md"), "again"), /EEXIST/);
    assert.equal(readFileSync(join(dir, "a", "made.md"), "utf8"), "text");
    assert.deepEqual(readdirSync(dir).filter((name) => name.includes(".tmp")), []);

    // A copied tree keeps the modes of its source, links stay links, and nothing is overwritten.
    mkdirSync(join(dir, "src-skill", "sub"), { recursive: true });
    chmodSync(join(dir, "src-skill"), 0o755);
    chmodSync(join(dir, "src-skill", "sub"), 0o750);
    writeFileSync(join(dir, "src-skill", "tool.sh"), "#!/bin/sh\n");
    chmodSync(join(dir, "src-skill", "tool.sh"), 0o755);
    writeFileSync(join(dir, "src-skill", "sub", "data.bin"), Buffer.from([0, 255]));
    chmodSync(join(dir, "src-skill", "sub", "data.bin"), 0o644);
    symlinkSync("/etc/hostname", join(dir, "src-skill", "outside"));
    copyTree(join(dir, "src-skill"), join(dir, "copied-skill"));
    assert.deepEqual(["", "sub", "tool.sh", "sub/data.bin"].map((name) => mode(join(dir, "copied-skill", name))), [0o755, 0o750, 0o755, 0o644]);
    assert.deepEqual([...readFileSync(join(dir, "copied-skill", "sub", "data.bin"))], [0, 255]);
    assert.equal(readlinkSync(join(dir, "copied-skill", "outside")), "/etc/hostname", "copied as a link, not followed");
    assert.ok(Math.abs(statSync(join(dir, "copied-skill", "tool.sh")).mtimeMs - statSync(join(dir, "src-skill", "tool.sh")).mtimeMs) < 0.01, "times are kept");
    utimesSync(join(dir, "src-skill", "sub"), new Date(1_000_000_000_000), new Date(1_000_000_000_000));
    copyTree(join(dir, "src-skill"), join(dir, "copied-again"));
    assert.equal(statSync(join(dir, "copied-again", "sub")).mtimeMs, 1_000_000_000_000, "also of folders");
    assert.throws(() => copyTree(join(dir, "src-skill"), join(dir, "copied-skill")), /EEXIST/);
  } finally {
    process.umask(old);
  }
});

test("a save that is refused or fails leaves the old content and no temp file", (t) => {
  const target = join(dir, "is-a-folder");
  mkdirSync(target);
  assert.throws(() => writeFileAtomic(target, "text"), DiskRefusal);
  assert.ok(statSync(target).isDirectory());
  // a file its owner made read-only is not replaced, although the folder would allow it
  const locked = join(dir, "read-only.md");
  writeFileSync(locked, "original\n");
  chmodSync(locked, 0o444);
  if (process.getuid?.() === 0) t.diagnostic("running as root: read-only files cannot be told apart");
  else {
    assert.throws(() => writeFileAtomic(locked, "changed\n"), /read-only/);
    assert.equal(readFileSync(locked, "utf8"), "original\n");
    assert.equal(mode(locked), 0o444);
  }
  // a pipe is never written to (nor replaced)
  try {
    execFileSync("mkfifo", [join(dir, "pipe.md")]);
    assert.throws(() => writeFileAtomic(join(dir, "pipe.md"), "text"), /not a regular file/);
    assert.ok(statSync(join(dir, "pipe.md")).isFIFO());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; // no mkfifo on this machine
  }
  assert.deepEqual(readdirSync(dir).filter((name) => name.includes(".tmp")), []);
});

test("the trash keeps a thing under its full path, moves links as links, and never overwrites", () => {
  const data = join(dir, "data");
  const trash = createTrash(data);
  const file = join(dir, "doomed.md");
  writeFileSync(file, "one");
  const first = trash.put(file);
  assert.match(first, new RegExp(`^${data}/trash/\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d${file}$`));
  assert.equal(readFileSync(first, "utf8"), "one");
  assert.equal(existsSync(file), false);
  // the same path again, within the same second: a second place, the first is kept
  writeFileSync(file, "two");
  const second = trash.put(file);
  assert.notEqual(second, first);
  assert.deepEqual([readFileSync(first, "utf8"), readFileSync(second, "utf8")], ["one", "two"]);
  assert.equal(statSync(join(data, "trash")).mode & 0o777, 0o700);

  // a link goes as a link; what it points to stays where it is
  writeFileSync(join(dir, "kept.md"), "kept");
  symlinkSync("kept.md", join(dir, "alias.md"));
  const moved = trash.put(join(dir, "alias.md"));
  assert.ok(lstatSync(moved).isSymbolicLink());
  assert.equal(readlinkSync(moved), "kept.md");
  assert.equal(readFileSync(join(dir, "kept.md"), "utf8"), "kept");

  // a folder with everything in it
  mkdirSync(join(dir, "skill", "sub"), { recursive: true });
  writeFileSync(join(dir, "skill", "sub", "x.bin"), Buffer.from([0, 1, 2, 255]));
  const folder = trash.put(join(dir, "skill"));
  assert.deepEqual([...readFileSync(join(folder, "sub", "x.bin"))], [0, 1, 2, 255]);

  writeFileSync(join(dir, "a.md"), "a");
  writeFileSync(join(dir, "b.md"), "b");
  assert.throws(() => moveAnywhere(join(dir, "a.md"), join(dir, "b.md")), /refusing to move/);
  assert.equal(readFileSync(join(dir, "b.md"), "utf8"), "b");
});

test("moving across disks copies first and removes the original only then (the trash may be on another disk than the file)", (t) => {
  // /dev/shm is a disk of its own on Linux; where there is no second disk to be had, there is nothing to try.
  const other = "/dev/shm";
  if (!existsSync(other) || statSync(other).dev === statSync(dir).dev) return t.skip("no second disk here");
  const far = mkdtempSync(join(other, "tdz-test-"));
  try {
    mkdirSync(join(far, "skill", "sub"), { recursive: true });
    writeFileSync(join(far, "skill", "SKILL.md"), "far away\n");
    writeFileSync(join(far, "skill", "sub", "tool.sh"), "#!/bin/sh\n");
    chmodSync(join(far, "skill", "sub", "tool.sh"), 0o755);
    symlinkSync("SKILL.md", join(far, "skill", "alias.md"));
    const put = createTrash(join(dir, "data2")).put(join(far, "skill"));
    assert.equal(existsSync(join(far, "skill")), false, "the original is gone");
    assert.equal(readFileSync(join(put, "SKILL.md"), "utf8"), "far away\n");
    assert.equal(mode(join(put, "sub", "tool.sh")), 0o755);
    assert.equal(readlinkSync(join(put, "alias.md")), "SKILL.md");

    // A folder that could not be removed completely afterwards is not touched at all: nothing is copied, nothing is half-gone.
    mkdirSync(join(far, "stuck", "locked", "deep"), { recursive: true });
    writeFileSync(join(far, "stuck", "SKILL.md"), "stays\n");
    writeFileSync(join(far, "stuck", "locked", "deep", "b.sh"), "stays too\n");
    chmodSync(join(far, "stuck", "locked"), 0o500);
    if (process.getuid?.() !== 0) {
      const trash = createTrash(join(dir, "data3"));
      assert.throws(() => trash.put(join(far, "stuck")), /copied to another disk and then removed, and the folder .*locked is read-only/);
      assert.equal(readFileSync(join(far, "stuck", "SKILL.md"), "utf8"), "stays\n");
      assert.equal(readFileSync(join(far, "stuck", "locked", "deep", "b.sh"), "utf8"), "stays too\n");
      assert.equal(existsSync(join(dir, "data3", "trash")) && readdirSync(join(dir, "data3", "trash")).some((stamp) => existsSync(join(dir, "data3", "trash", stamp, far, "stuck"))), false, "no copy was started");
    }
    chmodSync(join(far, "stuck", "locked"), 0o700);
    // …and neither is one with a pipe in it, which a copy would have to leave out
    try {
      execFileSync("mkfifo", [join(far, "stuck", "pipe")]);
      assert.throws(() => createTrash(join(dir, "data3")).put(join(far, "stuck")), /pipe, socket or device/);
      assert.ok(existsSync(join(far, "stuck", "SKILL.md")));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  } finally {
    rmSync(far, { recursive: true, force: true });
  }
});

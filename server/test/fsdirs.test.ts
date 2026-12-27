import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listDirs } from "../src/fsdirs.ts";
import { tempDir } from "./helpers.ts";

test("folder completion lists directory names only", () => {
  const home = tempDir();
  try {
    for (const name of ["projects", "Private", "music", ".config", "projects/alpha", "projects/beta"]) mkdirSync(join(home, name));
    writeFileSync(join(home, "projects.txt"), "secret");
    writeFileSync(join(home, "projects", "notes.md"), "secret");
    symlinkSync(join(home, "music"), join(home, "playlist"));
    symlinkSync(join(home, "projects.txt"), join(home, "pfile"));
    const names = (typed: string) => listDirs(typed, home).entries.map((e) => e.name);

    // a name being typed: siblings that start with it, any case; files and links to files never
    assert.deepEqual(names("~/p"), ["playlist", "Private", "projects"]);
    assert.deepEqual(names(join(home, "pro")), ["projects"]);
    // a trailing slash lists inside
    const inside = listDirs("~/projects/", home);
    assert.deepEqual(inside, {
      dir: join(home, "projects"),
      display: "~/projects",
      entries: [
        { name: "alpha", path: join(home, "projects", "alpha"), display: "~/projects/alpha" },
        { name: "beta", path: join(home, "projects", "beta"), display: "~/projects/beta" },
      ],
      exists: true,
      home,
    });
    // hidden folders only when asked for
    assert.deepEqual(names("~/"), ["music", "playlist", "Private", "projects"]);
    assert.deepEqual(names("~/."), [".config"]);
    assert.deepEqual(names(""), names("~/"));
    assert.deepEqual(names("~"), names("~/"));
    // "exists" is about the typed path itself
    assert.equal(listDirs("~/projects", home).exists, true);
    assert.equal(listDirs("~/proj", home).exists, false);
    assert.equal(listDirs("~/projects.txt", home).exists, false);
    // nothing to list
    assert.deepEqual(listDirs("~/nope/deeper/x", home), { dir: null, display: null, entries: [], exists: false, home });
    assert.deepEqual(listDirs("relative", home).dir, null);
    assert.deepEqual(names("~/projects.txt/"), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("folder completion stops at 50 entries, sorted", () => {
  const home = tempDir();
  try {
    for (let i = 0; i < 60; i++) mkdirSync(join(home, `d${String(i).padStart(2, "0")}`));
    const entries = listDirs("~/d", home).entries;
    assert.equal(entries.length, 50);
    assert.equal(entries[0]!.name, "d00");
    assert.equal(entries[49]!.name, "d49");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

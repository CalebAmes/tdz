// Undoing the retired zone: every link it made is found and removed, and what the links displaced comes back.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspectLegacyZone, restoreLegacyZone } from "../src/legacy-zone.ts";
import { buildOldZone, createFakeHosts, startTestServer, tempDir } from "./helpers.ts";

let base: string;
before(() => {
  base = tempDir();
});
after(() => rmSync(base, { recursive: true, force: true }));

/** Every file and link below `dir`, as "path = content" / "path -> target", for comparing a folder before and after. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string, prefix: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) out.push(`${prefix}${name} -> ${readlinkSync(path)}`);
      else if (stat.isDirectory()) walk(path, `${prefix}${name}/`);
      else out.push(`${prefix}${name} = ${readFileSync(path, "utf8")}`);
    }
  };
  walk(dir, "");
  return out;
}

test("no zone folder, or a zone nothing links into: nothing to report", () => {
  const home = join(base, "none", "home");
  assert.equal(inspectLegacyZone(join(base, "none", "zone"), home), null);
  assert.deepEqual(restoreLegacyZone(join(base, "none", "zone"), home), { restored: [], removed: [], problems: [] });
  const zone = join(base, "unlinked", "zone");
  buildOldZone(join(base, "unlinked", "home"), zone);
  // the same zone seen from a home it never linked into
  assert.equal(inspectLegacyZone(zone, join(base, "unlinked", "other-home")) === null, false, "the agent's project links are found by its agent.json");
  rmSync(join(base, "unlinked", "home"), { recursive: true });
  assert.equal(inspectLegacyZone(zone, join(base, "unlinked", "home")), null, "edited files alone are nothing to act on");
});

test("inspect: every link that still points into the zone, how it was made, and the person's edits in the zone", () => {
  const home = join(base, "a", "home");
  const zone = join(base, "a", "zone");
  const { project } = buildOldZone(home, zone);
  const found = inspectLegacyZone(zone, home)!;
  assert.equal(found.zonePath, zone);
  assert.deepEqual(found.links.map((l) => [l.display, l.how]), [
    ["~/.claude/CLAUDE.md", "adopted"],
    ["~/.claude/skills/review", "replaced"],
    ["~/.codex/AGENTS.md", "linked"],
    ["~/.codex/skills/review", "linked"],
    ["~/.config/opencode/AGENTS.md", "replaced"],
    ["~/projects/neon-market/.claude/skills/deploy", "adopted"],
    ["~/projects/neon-market/AGENTS.md", "replaced"],
    ["~/projects/neon-market/CLAUDE.local.md", "linked"],
  ]);
  assert.equal(found.links[0]!.at, join(home, ".claude", "CLAUDE.md"));
  // neither the real folder nor the link to elsewhere in the project is TDZ's
  assert.equal(found.links.some((l) => l.at.includes(".codex/skills/deploy") || l.at.includes(".opencode")), false);
  // the edits: everything the person wrote, not the bookkeeping, the trash, or a template nobody touched
  assert.deepEqual(found.edited.map((e) => e.display.replace(/^.*\/zone\//, "")), ["agents/neon/AGENTS.md", "agents/neon/skills/deploy/SKILL.md", "AGENTS.md", "skills/review/SKILL.md"]);
  assert.ok(existsSync(join(project, "AGENTS.md")));
});

test("restore: links removed, adopted things copied back as real ones, replaced ones moved back from the backup — the zone's own files untouched", () => {
  const home = join(base, "b", "home");
  const zone = join(base, "b", "zone");
  const { project, stamp } = buildOldZone(home, zone);
  const zoneBefore = snapshot(zone);
  // naming a link that can be put back changes nothing for it: it is put back
  const report = restoreLegacyZone(zone, home, new Set([join(home, ".claude", "CLAUDE.md")]));

  // every link but one: ~/.config/opencode/AGENTS.md replaced a file whose backup is gone — there is nothing to put there instead
  assert.deepEqual(report.removed.map((at) => at.replace(home, "~")), [
    "~/.claude/CLAUDE.md", "~/.claude/skills/review", "~/.codex/AGENTS.md", "~/.codex/skills/review",
    "~/projects/neon-market/.claude/skills/deploy", "~/projects/neon-market/AGENTS.md", "~/projects/neon-market/CLAUDE.local.md",
  ]);
  assert.deepEqual(report.restored.map((at) => at.replace(home, "~")), ["~/.claude/CLAUDE.md", "~/.claude/skills/review", "~/projects/neon-market/.claude/skills/deploy", "~/projects/neon-market/AGENTS.md"]);
  assert.deepEqual(report.problems.map((p) => [p.at.replace(home, "~"), /backup is no longer.*the link was left in place/.test(p.reason)]), [["~/.config/opencode/AGENTS.md", true]]);
  assert.equal(readlinkSync(join(home, ".config", "opencode", "AGENTS.md")), join(zone, "AGENTS.md"), "still the working link it was");

  const isRealFile = (path: string) => lstatSync(path).isFile();
  // adopted: the zone's current text, as a real file; the zone keeps its copy
  assert.ok(isRealFile(join(home, ".claude", "CLAUDE.md")));
  assert.equal(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), "# my own claude instructions\n\nEdited in the zone afterwards.\n");
  assert.ok(lstatSync(join(project, ".claude", "skills", "deploy")).isDirectory());
  assert.equal(readFileSync(join(project, ".claude", "skills", "deploy", "SKILL.md"), "utf8"), "project deploy, adopted\n");
  // replaced: the original is back
  assert.ok(lstatSync(join(home, ".claude", "skills", "review")).isDirectory());
  assert.equal(readFileSync(join(home, ".claude", "skills", "review", "SKILL.md"), "utf8"), "their review skill\n");
  assert.equal(readFileSync(join(project, "AGENTS.md"), "utf8"), "# project instructions, from before\n");
  // plain links: just gone
  for (const gone of [join(home, ".codex", "AGENTS.md"), join(home, ".codex", "skills", "review"), join(project, "CLAUDE.local.md")]) assert.equal(lstatSync(gone, { throwIfNoEntry: false }), undefined, gone);
  // not TDZ's: untouched
  assert.equal(readFileSync(join(project, ".codex", "skills", "deploy", "SKILL.md"), "utf8"), "the person's own, never linked\n");
  assert.equal(readlinkSync(join(project, ".opencode", "skill", "deploy")), join(home, "elsewhere"));
  // nothing half-done is left beside the restored things
  assert.deepEqual(readdirSync(join(home, ".claude")).sort(), ["CLAUDE.md", "skills"]);
  assert.deepEqual(readdirSync(project).filter((name) => name.includes("tdz-restore")), []);

  // the zone: everything still there, except the two backups that went home
  const movedBack = [`.backup/${stamp}${join(home, ".claude", "skills", "review", "SKILL.md")} = their review skill\n`, `.backup/${stamp}${join(project, "AGENTS.md")} = # project instructions, from before\n`];
  assert.deepEqual(snapshot(zone), zoneBefore.filter((line) => !movedBack.includes(line)));
  assert.equal(zoneBefore.length - snapshot(zone).length, 2);

  // what could not be undone is still reported; doing it again changes nothing
  assert.deepEqual(inspectLegacyZone(zone, home)!.links.map((l) => [l.display, l.how]), [["~/.config/opencode/AGENTS.md", "replaced"]]);
  const again = restoreLegacyZone(zone, home);
  assert.deepEqual([again.removed, again.restored, again.problems.length], [[], [], 1]);
  // the person decides that the link should go all the same (its text stays in the zone): only what is named, only links into the zone
  writeFileSync(join(home, "keep.md"), "not a link\n");
  const forced = restoreLegacyZone(zone, home, new Set([join(home, ".config", "opencode", "AGENTS.md"), join(home, "keep.md"), "/etc/passwd"]));
  assert.deepEqual(forced, { restored: [], removed: [join(home, ".config", "opencode", "AGENTS.md")], problems: [] });
  assert.equal(lstatSync(join(home, ".config", "opencode", "AGENTS.md"), { throwIfNoEntry: false }), undefined);
  assert.equal(readFileSync(join(home, "keep.md"), "utf8"), "not a link\n");
  assert.equal(readFileSync(join(zone, "AGENTS.md"), "utf8"), "# my own claude instructions\n\nEdited in the zone afterwards.\n", "the zone still has the text");
  assert.equal(inspectLegacyZone(zone, home), null, "nothing is left to report");
});

test("restore trusts nothing an old ledger says: no overwriting, no backup from outside the zone — and a link without its backup stays", () => {
  const home = join(base, "c", "home");
  const zone = join(base, "c", "zone");
  buildOldZone(home, zone);
  const outside = join(base, "c", "outside");
  mkdirSync(join(outside, "sub"), { recursive: true });
  writeFileSync(join(outside, "loose.md"), "not a backup\n");
  writeFileSync(join(outside, "sub", "secret.md"), "never TDZ's\n");
  writeFileSync(join(home, ".zshrc"), "# the person's shell setup\n");
  symlinkSync(outside, join(zone, ".backup", "planted")); // a link inside the backup folder that leads out of the zone
  const ledger = join(zone, "links.json");
  const entries = JSON.parse(readFileSync(ledger, "utf8"));
  entries[0] = { at: join(home, ".claude", "CLAUDE.md"), how: "replace", backup: ".backup/planted/sub/secret.md" }; // through the planted link
  entries[1].backup = "../outside/loose.md"; // by its text
  entries.push({ at: join(home, ".zshrc"), how: "adopt" }, { at: "relative/path", how: "adopt" }, "nonsense", { at: join(home, ".codex", "AGENTS.md"), how: "replace", backup: ".backup" });
  writeFileSync(ledger, JSON.stringify(entries));

  const report = restoreLegacyZone(zone, home);
  assert.equal(readFileSync(join(outside, "loose.md"), "utf8"), "not a backup\n");
  assert.equal(readFileSync(join(outside, "sub", "secret.md"), "utf8"), "never TDZ's\n", "a file the old version never touched is not moved");
  assert.equal(readFileSync(join(home, ".zshrc"), "utf8"), "# the person's shell setup\n", "named in the ledger, but not a link into the zone");
  assert.equal(report.removed.includes(join(home, ".zshrc")), false);
  // the three links whose "backups" are no backups are still links, and say why
  for (const at of [join(home, ".claude", "CLAUDE.md"), join(home, ".claude", "skills", "review"), join(home, ".codex", "AGENTS.md")]) {
    assert.ok(lstatSync(at).isSymbolicLink(), at);
    assert.match(report.problems.find((p) => p.at === at)!.reason, /the link was left in place/);
  }
  assert.equal(inspectLegacyZone(zone, home)!.links.length, 4, "those three and the one whose backup was already gone");

  // something already waiting where a restored thing is made ready: left alone, reported
  const project = join(home, "projects", "second");
  mkdirSync(project, { recursive: true });
  symlinkSync(join(zone, "AGENTS.md"), join(project, "AGENTS.md"));
  writeFileSync(join(project, "AGENTS.md.tdz-restore"), "the person's own file with an unlucky name\n");
  writeFileSync(ledger, JSON.stringify([{ at: join(project, "AGENTS.md"), how: "adopt" }]));
  const second = restoreLegacyZone(zone, home);
  assert.match(second.problems.find((p) => p.at === join(project, "AGENTS.md"))!.reason, /is in the way/);
  assert.ok(lstatSync(join(project, "AGENTS.md")).isSymbolicLink());
  assert.equal(readFileSync(join(project, "AGENTS.md.tdz-restore"), "utf8"), "the person's own file with an unlucky name\n");
});

test("over the API: null without a zone; with one, the list and the restore report", async () => {
  const plain = await startTestServer({ host: createFakeHosts().api });
  try {
    assert.deepEqual(await plain.api("GET", "/legacy-zone"), { status: 200, body: null });
    assert.deepEqual((await plain.api("POST", "/legacy-zone/restore")).body, { restored: [], removed: [], problems: [] });
  } finally {
    await plain.destroy();
  }
  const home = join(base, "d", "home");
  const zone = join(base, "d", "zone");
  buildOldZone(home, zone);
  const server = await startTestServer({ host: createFakeHosts().api, home, config: { TDZ_ZONE_DIR: zone } });
  try {
    const found = await server.api("GET", "/legacy-zone");
    assert.equal(found.status, 200);
    assert.equal(found.body.links.length, 8);
    assert.equal(found.body.edited.length, 4);
    const report = await server.api("POST", "/legacy-zone/restore");
    assert.equal(report.status, 200);
    assert.deepEqual([report.body.removed.length, report.body.restored.length, report.body.problems.length], [7, 4, 1]);
    const left = (await server.api("GET", "/legacy-zone")).body.links;
    assert.deepEqual(left.map((l: { display: string }) => l.display), ["~/.config/opencode/AGENTS.md"], "the one that could not be undone");
    assert.equal((await server.api("POST", "/legacy-zone/restore", { removeAnyway: "all" })).status, 400);
    assert.equal((await server.api("POST", "/legacy-zone/restore", { removeAnyway: [5] })).status, 400);
    // removing it anyway, by name; a link that CAN be put back is put back even when named
    const anyway = await server.api("POST", "/legacy-zone/restore", { removeAnyway: [left[0].at] });
    assert.deepEqual(anyway.body, { restored: [], removed: [left[0].at], problems: [] });
    assert.equal((await server.api("GET", "/legacy-zone")).body, null);
    // what came back is now the CLI's own global instructions file, shown in place
    const file = await server.api("GET", `/files?path=${encodeURIComponent(join(home, ".claude", "CLAUDE.md"))}`);
    assert.equal(file.status, 200);
    assert.match(file.body.content, /Edited in the zone afterwards/);
  } finally {
    await server.destroy();
  }
});

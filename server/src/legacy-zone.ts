// The retired "zone". An earlier TDZ kept the person's instructions and skills in a folder of its
// own (<repo>/zone) and linked them into ~/.claude, ~/.codex, ~/.config/opencode and project
// folders — sometimes moving the file that was there into the zone ("adopt") or into zone/.backup
// ("replace"). TDZ no longer owns files; this module finds the links that are still there and
// puts everything back. It never changes or removes what is inside the zone folder, except for
// moving a backup back to where it came from.
//
// Its inputs are files an old version wrote (ledgers, agent.json) and are not trusted: the only
// things ever removed are links that lead into the zone, and the only things ever moved are real
// contents of the zone's own .backup folder.
//
// Self-contained on purpose. DELETE this file, api/legacy-zone.ts, Config.zoneDir and the
// LegacyZone types in shared/api.ts once no installation can still have zone links: when the
// person has pressed "put everything back" (GET /api/legacy-zone answers null) on the machines
// that ran the phase-3 build.
import { compareNames } from "./names.ts";
import { readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { LegacyRestoreReport, LegacyZone } from "../../shared/api.ts";
import { copyTree, isDir, lstatOrNull, moveAnywhere, statOrNull } from "./disk.ts";
import { displayPath, expandHome, isInside } from "./paths.ts";

type Link = LegacyZone["links"][number];
/** One entry of the old links.json: what making a link displaced. */
type Displaced = { at: string; how: "adopt" | "replace"; backup?: string };
type CliPaths = { globalInstructions: string; globalSkills: string; projectInstructions: string; projectSkills: string };

const CLIS = ["claude", "codex", "opencode"] as const;
/** Where the old version linked to unless zone/cli-paths.json said otherwise. */
const OLD_CLI_PATHS: Record<(typeof CLIS)[number], CliPaths> = {
  claude: { globalInstructions: "~/.claude/CLAUDE.md", globalSkills: "~/.claude/skills", projectInstructions: "CLAUDE.local.md", projectSkills: ".claude/skills" },
  codex: { globalInstructions: "~/.codex/AGENTS.md", globalSkills: "~/.codex/skills", projectInstructions: "AGENTS.md", projectSkills: ".codex/skills" },
  opencode: { globalInstructions: "~/.config/opencode/AGENTS.md", globalSkills: "~/.config/opencode/skill", projectInstructions: "AGENTS.md", projectSkills: ".opencode/skill" },
};
/** Ended every instructions template the old version wrote; a file that still has it was never edited. */
const TEMPLATE_MARKER = "<!-- tdz: template, replace me -->";
/** The old version's own bookkeeping: not the person's writing. */
const BOOKKEEPING = new Set(["agent.json", "links.json", "cli-paths.json"]);
const MAX_EDITED = 200;
const MAX_READ_BYTES = 1024 * 1024;

/** The text of a small regular file, or null: nothing else is ever opened (a pipe would not answer, a huge file would stall everything). */
function smallText(path: string): string | null {
  const stat = statOrNull(path);
  if (!stat?.isFile() || stat.size > MAX_READ_BYTES) return null;
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(smallText(path) ?? "null");
  } catch {
    return null;
  }
}

function folderNames(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name).sort(compareNames);
  } catch {
    return [];
  }
}

/** The table of link places the old version used: its cli-paths.json where readable, the old defaults for the rest. */
function cliPaths(zone: string): CliPaths[] {
  const stored = readJson(join(zone, "cli-paths.json"));
  const table = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  return CLIS.map((cli) => {
    const entry = table[cli] && typeof table[cli] === "object" ? (table[cli] as Record<string, unknown>) : {};
    const paths = { ...OLD_CLI_PATHS[cli] };
    for (const field of Object.keys(paths) as (keyof CliPaths)[]) if (typeof entry[field] === "string" && entry[field]) paths[field] = entry[field] as string;
    return paths;
  });
}

function ledger(file: string): Displaced[] {
  const parsed = readJson(file);
  return Array.isArray(parsed) ? parsed.filter((entry): entry is Displaced => !!entry && typeof entry.at === "string" && (entry.how === "adopt" || entry.how === "replace")) : [];
}

/** Where the symlink at `at` leads when it leads into the zone (by its text, or as the OS resolves it); null otherwise. */
function targetInZone(at: string, zone: string): string | null {
  if (!lstatOrNull(at)?.isSymbolicLink()) return null;
  const literal = resolve(dirname(at), readlinkSync(at));
  if (isInside(zone, literal)) return literal;
  try {
    const real = realpathSync.native(literal);
    return isInside(zone, real) ? real : null;
  } catch {
    return null;
  }
}

type Found = { at: string; target: string; displaced: Displaced | undefined };

/**
 * Every place the old version may have linked — worked out the way it planned its links (the
 * three CLIs' global files and skills for the root; each agent's project), plus whatever its
 * ledgers recorded — that still holds a link into the zone.
 */
function findLinks(zone: string, home: string): Found[] {
  const places = new Map<string, Displaced | undefined>();
  const consider = (at: string, displaced?: Displaced) => {
    if (isAbsolute(at) && !at.includes("\0")) places.set(at, displaced ?? places.get(at));
  };
  const table = cliPaths(zone);
  const rootSkills = folderNames(join(zone, "skills"));
  for (const paths of table) {
    consider(expandHome(paths.globalInstructions, home));
    for (const skill of rootSkills) consider(join(expandHome(paths.globalSkills, home), skill));
  }
  const agents = folderNames(join(zone, "agents"));
  for (const agent of agents) {
    const config = readJson(join(zone, "agents", agent, "agent.json"));
    const project = config && typeof config === "object" ? (config as { project?: unknown }).project : null;
    if (typeof project !== "string" || !isAbsolute(project)) continue;
    const skills = folderNames(join(zone, "agents", agent, "skills"));
    for (const paths of table) {
      consider(join(project, paths.projectInstructions));
      for (const skill of skills) consider(join(project, paths.projectSkills, skill));
    }
  }
  for (const file of [join(zone, "links.json"), ...agents.map((agent) => join(zone, "agents", agent, "links.json"))]) {
    for (const entry of ledger(file)) consider(entry.at, entry);
  }

  const found: Found[] = [];
  for (const [at, displaced] of places) {
    const target = targetInZone(at, zone);
    if (target !== null) found.push({ at, target, displaced });
  }
  return found.sort((a, b) => compareNames(a.at, b.at));
}

/** The person's own writing in the zone: every file that is not bookkeeping, not hidden, and not an instructions template nobody touched. */
function editedFiles(zone: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareNames(a.name, b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_EDITED || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 8) walk(path, depth + 1);
      } else if (entry.isFile() && !BOOKKEEPING.has(entry.name)) {
        if (entry.name === "AGENTS.md" && smallText(path)?.includes(TEMPLATE_MARKER)) continue;
        out.push(path);
      }
    }
  };
  walk(zone, 0);
  return out;
}

function zoneFolder(zoneDir: string): string | null {
  try {
    const real = realpathSync.native(zoneDir);
    return isDir(real) ? real : null;
  } catch {
    return null;
  }
}

const howOf = (displaced: Displaced | undefined): Link["how"] => (displaced?.how === "adopt" ? "adopted" : displaced?.how === "replace" ? "replaced" : "linked");

/** What is left of the old zone's links, or null when there is no zone folder or no link into it remains. */
export function inspectLegacyZone(zoneDir: string, home: string): LegacyZone | null {
  const zone = zoneFolder(zoneDir);
  if (!zone) return null;
  const links = findLinks(zone, home);
  if (links.length === 0) return null;
  return {
    links: links.map(({ at, displaced }) => ({ at, display: displayPath(at, home), how: howOf(displaced) })),
    edited: editedFiles(zone).map((path) => ({ path, display: displayPath(path, home) })),
    zonePath: zone,
  };
}

/** The backup a "replace" entry names, when it really is something inside the zone's .backup folder (links followed); null otherwise. */
function backupOf(zone: string, displaced: Displaced): string | null {
  if (!displaced.backup) return null;
  try {
    const store = realpathSync.native(join(zone, ".backup"));
    const backup = realpathSync.native(resolve(zone, displaced.backup));
    return backup !== store && isInside(store, backup) ? backup : null;
  } catch {
    return null; // not there
  }
}

/**
 * Removes every link into the zone and puts back what making it displaced: an adopted file or
 * folder is copied back from the zone as a real one (the zone keeps its copy), a replaced one is
 * moved back from zone/.backup. The thing to put back is made ready beside the link first and
 * the link is removed last, so a link is only ever exchanged for what belongs there. When there
 * is nothing to put back (a backup that is gone), the link stays and the report says so — unless
 * its path is in `removeAnyway`: then the person has decided that the link should go all the same
 * (what it showed stays in the zone folder). Each link is handled on its own; what goes wrong is
 * reported and the rest carries on.
 */
export function restoreLegacyZone(zoneDir: string, home: string, removeAnyway: ReadonlySet<string> = new Set()): LegacyRestoreReport {
  const report: LegacyRestoreReport = { restored: [], removed: [], problems: [] };
  const zone = zoneFolder(zoneDir);
  if (!zone) return report;
  for (const { at, target, displaced } of findLinks(zone, home)) {
    try {
      // Where what belongs at `at` is to come from; null for a plain link, "" when it should come from somewhere but cannot.
      const source = !displaced ? null : displaced.how === "adopt" ? (statOrNull(target) ? target : "") : (backupOf(zone, displaced) ?? "");
      if (source === null || (source === "" && removeAnyway.has(at))) {
        unlinkSync(at);
        report.removed.push(at);
        continue;
      }
      if (source === "") {
        throw new Error(
          displaced!.how === "adopt"
            ? `${displayPath(target, home)} is no longer in the zone, so there is nothing to put back; the link was left in place`
            : "its backup is no longer in the zone's .backup folder, so there is nothing to put back; the link was left in place",
        );
      }
      const ready = `${at}.tdz-restore`; // beside the link: the final step is a rename within one folder
      if (lstatOrNull(ready)) throw new Error(`${displayPath(ready, home)} is in the way; the link was left in place`);
      if (displaced!.how === "adopt") {
        try {
          copyTree(source, ready);
        } catch (err) {
          rmSync(ready, { recursive: true, force: true }); // our own half-made copy; the zone still has the whole thing
          throw new Error(`it could not be copied back from the zone (${(err as Error).message}); the link was left in place`);
        }
      } else {
        moveAnywhere(source, ready);
      }
      unlinkSync(at);
      report.removed.push(at);
      try {
        renameSync(ready, at);
      } catch (err) {
        throw new Error(`the link was removed, but what belongs there could not be given its name (${(err as Error).message}); it is at ${ready}`);
      }
      report.restored.push(at);
    } catch (err) {
      report.problems.push({ at, reason: (err as Error).message });
    }
  }
  return report;
}

// Finding the agents below a root: a walk of the folder tree, a few levels deep, that notes every
// folder holding instructions or skills (and every knowledge base it passes). The person's files
// change behind TDZ's back all the time, so nothing is stored — a scan is cheap (one directory
// read per folder) and its result is only kept for a few seconds.
import { compareNames } from "../names.ts";
import { readdirSync } from "node:fs";
import type { Dirent } from "node:fs";
import { basename, join } from "node:path";
import type { ContextSettings } from "../../../shared/api.ts";
import { realPathOf, statOrNull } from "../disk.ts";
import { isInside } from "../paths.ts";
import { findKbDir, findSkills, hasInstructions } from "./folder.ts";
import type { FolderOptions } from "./folder.ts";

/** A scan gives up after this many folders: someone pointed TDZ at a whole disk of projects. */
const MAX_FOLDERS = 5000;
const DEFAULT_CACHE_MS = 3000;
const ALWAYS_SKIPPED = ["node_modules"];

export type FoundAgent = {
  path: string;
  /** Relative to the root, "" for the root itself; forward slashes. */
  relPath: string;
  depth: number;
  name: string;
  hasInstructions: boolean;
  skillCount: number;
  /** Its knowledge-base folder (real path), if it has one. */
  kbDir: string | null;
};

export type RootScan = {
  /** The root itself first (always listed), then every folder below it with instructions or skills, by path. */
  agents: FoundAgent[];
  /** Every knowledge-base folder met, including those of folders that are not agents. */
  kbs: { dir: string; owner: string }[];
  /** True when the walk stopped at MAX_FOLDERS. */
  truncated: boolean;
};

type ScanOptions = Pick<FolderOptions, "settings" | "inScope">;

function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareNames(a.name, b.name));
  } catch {
    return [];
  }
}

const comparePaths = (a: string, b: string) => {
  const left = a.split("/");
  const right = b.split("/");
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return compareNames(left[i]!, right[i]!);
  }
  return left.length - right.length;
};

/**
 * Walks `root` down to `settings.scanDepth` levels. Not entered: hidden folders, node_modules, the
 * skills and knowledge-base folders themselves (what is in them is not an agent), links that lead
 * out of the root, and any folder the walk has already been in under another name.
 */
export function scanRoot(root: string, options: ScanOptions): RootScan {
  const { settings } = options;
  const scan: RootScan = { agents: [], kbs: [], truncated: false };
  let realRoot: string;
  try {
    realRoot = realPathOf(root);
  } catch {
    return scan;
  }
  if (!statOrNull(realRoot)?.isDirectory()) return scan;

  const lower = (names: string[]) => names.map((name) => name.toLowerCase());
  const instructionNames = lower(settings.instructionNames);
  const skillHeads = lower(settings.skillDirs.map((dir) => dir.split("/")[0]!));
  const kbNames = lower(settings.kbDirs);
  const notEntered = new Set([...skillHeads, ...kbNames, ...ALWAYS_SKIPPED]);

  const visited = new Set<string>([realRoot]);
  // Linked folders wait until the real tree has been walked, so a folder is listed where it
  // really is rather than under whichever link happened to be read first.
  const links: { path: string; relPath: string; depth: number }[] = [];

  const visit = (dir: string, realDir: string, relPath: string, depth: number) => {
    if (visited.size > MAX_FOLDERS) {
      scan.truncated = true;
      return;
    }
    const entries = entriesOf(dir);
    // One directory read says which of the questions below are worth asking the disk at all.
    const present = new Set(entries.map((entry) => entry.name.toLowerCase()));
    const withInstructions = instructionNames.some((name) => present.has(name)) && hasInstructions(dir, settings);
    const skillCount = skillHeads.some((name) => present.has(name)) ? findSkills(dir, settings).length : 0;
    const kbDir = kbNames.some((name) => present.has(name)) ? findKbDir(dir, options) : null;
    if (depth === 0 || withInstructions || skillCount > 0) {
      scan.agents.push({ path: dir, relPath, depth, name: basename(dir), hasInstructions: withInstructions, skillCount, kbDir });
    }
    if (kbDir) scan.kbs.push({ dir: kbDir, owner: dir });
    if (depth >= settings.scanDepth) return;

    for (const entry of entries) {
      if (entry.name.startsWith(".") || notEntered.has(entry.name.toLowerCase())) continue;
      const child = join(dir, entry.name);
      const childRel = relPath === "" ? entry.name : `${relPath}/${entry.name}`;
      if (entry.isSymbolicLink()) links.push({ path: child, relPath: childRel, depth: depth + 1 });
      else if (entry.isDirectory()) {
        const realChild = join(realDir, entry.name);
        if (visited.has(realChild)) continue;
        visited.add(realChild);
        visit(child, realChild, childRel, depth + 1);
      }
    }
  };

  visit(root, realRoot, "", 0);
  for (let next = 0; next < links.length; next++) {
    const link = links[next]!;
    if (!statOrNull(link.path)?.isDirectory()) continue;
    let real: string;
    try {
      real = realPathOf(link.path);
    } catch {
      continue;
    }
    if (!isInside(realRoot, real) || visited.has(real)) continue;
    visited.add(real);
    visit(link.path, real, link.relPath, link.depth);
  }
  const [first, ...rest] = scan.agents;
  scan.agents = first ? [first, ...rest.sort((a, b) => comparePaths(a.relPath, b.relPath))] : [];
  return scan;
}

export type Discovery = ReturnType<typeof createDiscovery>;

export type DiscoveryDeps = {
  settings: () => ContextSettings;
  /** The scope rule's view of this moment (see ScopeReader). */
  reader: () => Pick<FolderOptions, "inScope">;
  /** How long a scan is good for; a few seconds by default. */
  cacheMs?: number;
  log?: (message: string) => void;
  now?: () => number;
};

export function createDiscovery(deps: DiscoveryDeps) {
  const now = deps.now ?? Date.now;
  const cacheMs = deps.cacheMs ?? DEFAULT_CACHE_MS;
  const cache = new Map<string, { at: number; scan: RootScan }>();

  return {
    /** The agents and knowledge bases below `root`; at most a few seconds old. */
    scan(root: string): RootScan {
      const cached = cache.get(root);
      if (cached && now() - cached.at < cacheMs) return cached.scan;
      const scan = scanRoot(root, { settings: deps.settings(), inScope: deps.reader().inScope });
      if (scan.truncated) deps.log?.(`${root}: more than ${MAX_FOLDERS} folders; only part of it was searched for agents`);
      cache.set(root, { at: now(), scan });
      return scan;
    },
    /** Call after anything TDZ itself changed on disk or in the settings, so the next listing shows it. */
    invalidate(): void {
      cache.clear();
    },
  };
}

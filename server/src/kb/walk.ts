// Listing what is in a knowledge-base folder: every file below it, with the little the disk knows
// (size, time of last change). Hidden files and folders, node_modules and linked folders are not
// entered; a linked file is listed only when it leads to a file inside the same knowledge base that
// would be listed under its own name too.
import { compareNames } from "../names.ts";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import type { KbDocKind } from "../../../shared/api.ts";
import { isInside } from "../paths.ts";

export const MAX_ENTRIES = 5000;
export const MAX_DEPTH = 8;

const KINDS: Record<string, KbDocKind> = {
  ".md": "markdown", ".markdown": "markdown",
  ".html": "html", ".htm": "html",
  ".txt": "text",
  // data and logs an agent leaves next to its notes: shown as plain text, searched, not edited here
  ".json": "text", ".yaml": "text", ".yml": "text", ".toml": "text", ".csv": "text", ".log": "text",
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".gif": "image", ".webp": "image", ".svg": "image", ".avif": "image",
};

export const kindOf = (path: string): KbDocKind => KINDS[extname(path).toLowerCase()] ?? "other";
/** The kinds that are documents — read, searched and counted; the rest is what documents use. */
export const isDocument = (kind: KbDocKind) => kind === "markdown" || kind === "html" || kind === "text";
const EDITABLE = new Set([".md", ".markdown", ".html", ".htm", ".txt"]);
/** The documents TDZ also writes: notes and pages. Data files (.json, .yaml, .csv, .log …) are read, never written. */
export const isEditable = (path: string) => EDITABLE.has(extname(path).toLowerCase());

/**
 * File names the agent CLIs keep their settings and credentials under (opencode.json holds provider
 * keys, codex's auth.json its login). TDZ shows what these say about MCP servers through
 * context/mcp.ts, with the secrets removed — and never hands the files themselves out, whatever
 * folder a knowledge base is. (.mcp.json and .claude.json are hidden by their dot already.)
 */
const CLI_CONFIG_NAMES = new Set(["mcp.json", "opencode.json", "opencode.jsonc", "config.toml", "settings.json", "settings.local.json", "auth.json"]);
function isCliConfigName(name: string): boolean {
  const lower = name.toLowerCase(); // the person's disk does not tell "Config.toml" from "config.toml"
  return CLI_CONFIG_NAMES.has(lower) || lower.startsWith("credentials");
}

/** Names that are never part of a knowledge base: dot-files and dot-folders (editor state, secrets), dependencies, the CLIs' settings files. */
export const isHiddenName = (name: string) => name.startsWith(".") || name === "node_modules" || isCliConfigName(name);

/**
 * Is the real file `real`, inside the knowledge base at `realDir`, one of those that are never part
 * of it? A name is judged where the file IS, not only where it is reached from: a link called
 * notes.json that leads to the opencode.json beside it (or into a dot-folder) is that file.
 */
export const isHiddenInside = (realDir: string, real: string) => relative(realDir, real).split(sep).some(isHiddenName);

export type KbFile = {
  /** Path inside the knowledge base, forward slashes. */
  path: string;
  kind: KbDocKind;
  size: number;
  mtimeMs: number;
};

/**
 * Every file of the knowledge base at `realDir` (a real path), sorted by path; at most
 * MAX_ENTRIES, MAX_DEPTH folders deep. Done in one go, without giving way to other work: a few
 * thousand files take a few milliseconds this way, and many times that when every file waits its turn.
 */
export function walkKb(realDir: string): KbFile[] {
  const files: KbFile[] = [];
  const walk = (dir: string, prefix: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // gone or unreadable since its parent was read
    }
    entries.sort((a, b) => compareNames(a.name, b.name));
    for (const entry of entries) {
      if (files.length >= MAX_ENTRIES) return;
      if (isHiddenName(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) walk(path, prefix + entry.name + "/", depth + 1);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      try {
        if (entry.isSymbolicLink()) {
          const real = realpathSync(path);
          if (!isInside(realDir, real) || isHiddenInside(realDir, real)) continue;
        }
        const found = statSync(path);
        if (found.isFile()) files.push({ path: prefix + entry.name, kind: kindOf(entry.name), size: found.size, mtimeMs: found.mtimeMs });
      } catch {
        // vanished, or a link to nowhere
      }
    }
  };
  walk(realDir, "", 0);
  return files;
}

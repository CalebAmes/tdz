// What one folder holds, read straight from disk: its instruction files (grouped by the real file
// they lead to), its skills (each real skill folder once, however many skills folders lead to it)
// and its knowledge-base folder. Nothing here decides what may be touched — callers pass that in.
import { compareNames } from "../names.ts";
import { closeSync, openSync, readdirSync, readlinkSync, readSync } from "node:fs";
import type { Dirent } from "node:fs";
import { basename, join } from "node:path";
import type { ContextSettings, InstructionDoc, Skill } from "../../../shared/api.ts";
import { isDir, lstatOrNull, realPathOf, statOrNull } from "../disk.ts";
import { parseFrontMatter } from "../frontmatter.ts";
import { displayPath } from "../paths.ts";

export const SKILL_FILE = "SKILL.md";
const MAX_SKILL_FILES = 200;
const MAX_SKILL_DEPTH = 8;
const MAX_SKILLS_PER_FOLDER = 500;
const DESCRIPTION_MAX = 500;
/** Front matter sits at the top; no need to read a whole SKILL.md to find the description. */
const HEAD_BYTES = 8192;

export type FolderOptions = {
  settings: ContextSettings;
  home: string;
  /** May this real path be read and written? (the scope rule) */
  inScope: (real: string) => boolean;
};

function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return []; // missing, unreadable, not a folder: nothing there
  }
}

/** The first bytes of a file as text, "" when it cannot be read. */
function readHead(path: string, bytes = HEAD_BYTES): string {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(bytes);
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, bytes, 0));
  } catch {
    return "";
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * The instruction documents of `dir`. Names that resolve to the same real file are one document
 * (CLAUDE.md linked to AGENTS.md is the normal case); the name that is the file itself comes first.
 * Whether a name is present is asked of the OS, name by name, so on a case-insensitive disk a
 * file spelled "claude.md" is found as CLAUDE.md — as the CLIs themselves would find it.
 */
export function readInstructions(dir: string, options: Pick<FolderOptions, "settings" | "home" | "inScope">): InstructionDoc[] {
  const names = options.settings.instructionNames;
  const docs = new Map<string, InstructionDoc>();
  const missing: string[] = [];
  for (const name of names) {
    const path = join(dir, name);
    const own = lstatOrNull(path);
    if (!own) {
      missing.push(name);
      continue;
    }
    const target = statOrNull(path);
    if (!target?.isFile()) continue; // a folder by that name, or a link that leads nowhere: neither a document nor a free name
    let real: string;
    try {
      real = realPathOf(path);
    } catch {
      continue;
    }
    const doc = docs.get(real);
    if (!doc) docs.set(real, { path: real, display: displayPath(real, options.home), size: target.size, mtimeMs: target.mtimeMs, names: [name], missingNames: [], editable: options.inScope(real) });
    else if (own.isSymbolicLink()) doc.names.push(name);
    else doc.names.unshift(name);
  }
  // Every free name could become a link to any of the documents; the person chooses.
  return [...docs.values()].map((doc) => ({ ...doc, missingNames: [...missing] }));
}

/** The instruction names in `dir` that are links leading nowhere, with what each link says. */
export function brokenInstructionLinks(dir: string, names: readonly string[]): { name: string; target: string }[] {
  const broken: { name: string; target: string }[] = [];
  for (const name of names) {
    const path = join(dir, name);
    if (!lstatOrNull(path)?.isSymbolicLink() || statOrNull(path)) continue;
    try {
      broken.push({ name, target: readlinkSync(path) });
    } catch {
      // gone since the look
    }
  }
  return broken;
}

/** One instructions file on its own (a CLI's global one), or null when it is not there. */
export function readInstructionFile(path: string, options: Pick<FolderOptions, "home" | "inScope">): InstructionDoc | null {
  const target = statOrNull(path);
  if (!target?.isFile()) return null;
  try {
    const real = realPathOf(path);
    return { path: real, display: displayPath(real, options.home), size: target.size, mtimeMs: target.mtimeMs, names: [basename(path)], missingNames: [], editable: options.inScope(real) };
  } catch {
    return null;
  }
}

/** True when `dir` directly holds at least one instruction file. */
export function hasInstructions(dir: string, settings: ContextSettings): boolean {
  return settings.instructionNames.some((name) => statOrNull(join(dir, name))?.isFile() === true);
}

export type FoundSkill = { name: string; /** The real skill folder. */ dir: string; via: string[] };

/**
 * The skills of `dir`: every folder with a SKILL.md inside one of its skills folders, each real
 * folder once. `via` lists every skills folder that leads to it ("skills" and ".claude/skills" when
 * the second is a link to the first).
 */
export function findSkills(dir: string, settings: ContextSettings): FoundSkill[] {
  return findSkillsIn(settings.skillDirs.map((via) => ({ via, path: join(dir, via) })));
}

/** The skills in the given skills folders, each real skill folder once. */
export function findSkillsIn(skillsDirs: { via: string; path: string }[]): FoundSkill[] {
  const found = new Map<string, FoundSkill>();
  for (const { via, path: skillsDir } of skillsDirs) {
    if (!isDir(skillsDir)) continue;
    let realSkillsDir: string;
    try {
      realSkillsDir = realPathOf(skillsDir);
    } catch {
      continue;
    }
    for (const entry of entriesOf(realSkillsDir)) {
      if (found.size >= MAX_SKILLS_PER_FOLDER) break;
      if (entry.name.startsWith(".") || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
      const path = join(realSkillsDir, entry.name);
      if (!statOrNull(join(path, SKILL_FILE))?.isFile()) continue;
      let real = path;
      if (entry.isSymbolicLink()) {
        try {
          real = realPathOf(path);
        } catch {
          continue;
        }
      }
      const skill = found.get(real);
      if (skill) {
        if (!skill.via.includes(via)) skill.via.push(via);
      } else found.set(real, { name: entry.name, dir: real, via: [via] });
    }
  }
  return [...found.values()].sort((a, b) => compareNames(a.name, b.name));
}

/** The files of a skill folder apart from SKILL.md, relative to it; hidden files and links are not listed. */
function skillFiles(folder: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string, depth: number) => {
    for (const entry of entriesOf(dir).sort((a, b) => compareNames(a.name, b.name))) {
      if (out.length >= MAX_SKILL_FILES) return;
      if (entry.name.startsWith(".") || (prefix === "" && entry.name === SKILL_FILE)) continue;
      if (entry.isDirectory()) {
        if (depth < MAX_SKILL_DEPTH) walk(join(dir, entry.name), prefix + entry.name + "/", depth + 1);
      } else if (entry.isFile()) out.push(prefix + entry.name);
    }
  };
  walk(folder, "", 0);
  return out;
}

/** "description:" from the front matter of a SKILL.md (a real, regular file), one line, "" when there is none. */
function skillDescription(skillFile: string): string {
  const description = parseFrontMatter(readHead(skillFile)).values.description ?? "";
  return description.replace(/\s+/g, " ").slice(0, DESCRIPTION_MAX);
}

/**
 * A skill as the cascade shows it. What is in it is read only as far as the scope rule reaches:
 * a skill folder that is a link to somewhere else is named but not listed, and a SKILL.md that is
 * a link to a file elsewhere is not read — a description is content like any other.
 */
export function describeSkill(found: FoundSkill, options: Pick<FolderOptions, "home" | "inScope">): Skill {
  const folderOpen = options.inScope(found.dir);
  let skillFile: string | null = null;
  try {
    const real = realPathOf(join(found.dir, SKILL_FILE));
    if (folderOpen && options.inScope(real) && statOrNull(real)?.isFile()) skillFile = real;
  } catch {
    // cannot be followed: not read
  }
  return {
    name: found.name,
    description: skillFile ? skillDescription(skillFile) : "",
    dir: found.dir,
    display: displayPath(found.dir, options.home),
    via: found.via,
    files: folderOpen ? skillFiles(found.dir) : [],
    editable: skillFile !== null,
  };
}

/**
 * The knowledge-base folder of `dir` (its real path), or null. A link counts only when what it
 * leads to is itself a place TDZ may touch — a "kb" that is a link to the home directory is not a
 * knowledge base.
 */
export function findKbDir(dir: string, options: Pick<FolderOptions, "settings" | "inScope">): string | null {
  for (const name of options.settings.kbDirs) {
    const path = join(dir, name);
    if (!isDir(path)) continue;
    try {
      const real = realPathOf(path);
      if (options.inScope(real)) return real;
    } catch {
      // unreadable on the way: not a knowledge base we can show
    }
  }
  return null;
}

/** Does `dir` hold agent context of its own — an instruction file, or at least one skill? */
export function hasContext(dir: string, settings: ContextSettings): boolean {
  return hasInstructions(dir, settings) || findSkills(dir, settings).length > 0;
}

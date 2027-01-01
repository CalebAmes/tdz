// The folder of an added account: made once, and only ever written in by adding links that are missing.
// Nothing here opens, changes or removes anything in the first account's folder; the links lead into it.
import { mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createFile, lstatOrNull, statOrNull } from "../disk.ts";
import { wrongState } from "../errors.ts";
import { displayPath, isInside } from "../paths.ts";

/** Where Claude Code keeps the first account's things. */
const firstFolder = (home: string) => join(home, ".claude");

/**
 * What a shared account has from the first one through links. Left out on purpose: .claude.json and the credentials (the sign-in,
 * trusted folders, MCP servers), and history.jsonl (the prompts of the up arrow). "file-history" goes with "projects":
 * without it a conversation begun in one account could not be rewound in the other.
 */
const LINKED: readonly { name: string; kind: "file" | "folder" }[] = [
  { name: "settings.json", kind: "file" },
  { name: "skills", kind: "folder" },
  { name: "commands", kind: "folder" },
  { name: "agents", kind: "folder" },
  { name: "rules", kind: "folder" },
  { name: "projects", kind: "folder" },
  { name: "file-history", kind: "folder" },
];
const INSTRUCTIONS = "CLAUDE.md";
/** Claude Code resolves the "~" itself. */
const IMPORT_LINE = "@~/.claude/CLAUDE.md\n";
const PLUGINS = "plugins";

const SLUG_MAX = 32;
/** How many numbered folders are tried when the plain name is taken. */
const TRIES = 50;

/** "Work (big)" → "work-big": a folder name no shell or file system trips over. */
export function slugOf(name: string): string {
  const plain = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return plain.slice(0, SLUG_MAX).replace(/^-+|-+$/g, "") || "account";
}

const candidates = (home: string, name: string) => Array.from({ length: TRIES }, (_, i) => join(home, `.claude-${slugOf(name)}${i === 0 ? "" : `-${i + 1}`}`));
const noneFree = (home: string, name: string) => wrongState(`${displayPath(candidates(home, name)[0]!, home)} and all its numbered neighbors exist already; choose another name`);

/** The folder an account of this name would get now. */
export function freeFolder(home: string, name: string): string {
  const free = candidates(home, name).find((dir) => lstatOrNull(dir) === null);
  if (free === undefined) throw noneFree(home, name);
  return free;
}

const isThere = (path: string, kind: "file" | "folder") => {
  const found = statOrNull(path);
  return kind === "file" ? found?.isFile() === true : found?.isDirectory() === true;
};

/** What a shared account would have from the first one as things are, as names in its folder. */
export function shares(home: string): string[] {
  const first = firstFolder(home);
  const names = LINKED.filter(({ name, kind }) => isThere(join(first, name), kind)).map(({ name }) => name);
  if (isThere(join(first, INSTRUCTIONS), "file")) names.push(INSTRUCTIONS);
  if (isThere(join(first, PLUGINS), "folder")) names.push(PLUGINS);
  return names;
}

/**
 * Makes the folder and, when shared, what is in it. A name something has already, whatever it is (also a link that leads nowhere), is left
 * alone and the next one tried: mkdir itself refuses it, so nothing can get in between a look and the making.
 */
export function makeFolder(home: string, name: string, share: boolean): string {
  for (const dir of candidates(home, name)) {
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
    try {
      if (share) {
        linkMissing(home, dir);
        createFile(join(dir, INSTRUCTIONS), IMPORT_LINE);
      }
    } catch (err) {
      rmSync(dir, { recursive: true, force: true }); // made a moment ago, by this call; links in it are removed, not followed
      throw err;
    }
    return dir;
  }
  throw noneFree(home, name);
}

/**
 * Links what the first account has and this folder does not. Called again at every start in the account, for what came
 * later; whatever is under a name already stays as it is.
 */
export function linkMissing(home: string, dir: string): void {
  for (const { name, kind } of LINKED) {
    const source = join(firstFolder(home), name);
    const link = join(dir, name);
    if (isThere(source, kind) && lstatOrNull(link) === null) symlinkSync(source, link);
  }
}

/** Is it still the folder that was made, and not gone or replaced by a link to somewhere else? */
export const isOwnFolder = (dir: string) => lstatOrNull(dir)?.isDirectory() === true;

/** The first account's plugins, for a shared one: they are found by a variable, not in the config folder. */
export const pluginFolder = (home: string) => join(firstFolder(home), PLUGINS);

const realPath = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/**
 * Would Claude find the conversation saved in `file` from an account whose folder is `configDir` (null: the first one)? Looks at where
 * the paths lead, not into the file. A shared folder without "projects" gets its link at the next start (linkMissing).
 */
export function findsConversation(home: string, configDir: string | null, file: string): boolean {
  const first = join(firstFolder(home), "projects");
  const own = configDir === null ? first : join(configDir, "projects");
  const saved = realPath(file);
  const there = realPath(lstatOrNull(own) === null ? first : own);
  return saved !== null && there !== null && isInside(there, saved);
}

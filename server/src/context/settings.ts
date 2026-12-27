// What counts as agent context, and where: the names of instruction files, skills folders and
// knowledge-base folders, how deep to look below a root, and each CLI's user-level places. Kept in
// the database (settings table, one JSON value); the defaults are in the contract.
//
// These settings decide what the scope rule lets in, so they are checked as strictly as a path:
// names cannot name dot-files or other programs' folders, and the CLIs' places are judged by
// where they really lead (see places.ts).
import { DEFAULT_CONTEXT_SETTINGS } from "../../../shared/api.ts";
import type { CliName, ContextSettings } from "../../../shared/api.ts";
import type { Db } from "../db/database.ts";
import { badInput } from "../errors.ts";
import { expandHome } from "../paths.ts";
import type { Places } from "./places.ts";

export const CLI_NAMES: readonly CliName[] = ["claude", "codex", "opencode"];
const KEY = "context";
const MAX_LIST = 12;
const MAX_SCAN_DEPTH = 8;
const MAX_PATH = 1000;
/** One visible file or folder name: no separators (it cannot climb out of its folder), no leading dot. */
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
/** The hidden folder a tool keeps in a project (".claude", ".agents"): allowed only as the first part of a skills folder. */
const TOOL_FOLDER = /^\.[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
/** Folder names TDZ never looks into or writes to, whatever the settings say. */
const NEVER = new Set([".git", "node_modules"]);

const isName = (value: string) => NAME.test(value) && !value.includes("..") && !NEVER.has(value.toLowerCase());
/** Instruction files are markdown: "AGENTS.md" can be a setting, "id_rsa" or ".zshrc" cannot. */
const isInstructionName = (value: string) => isName(value) && /\.md$/i.test(value);

/**
 * A skills folder, relative to an agent folder. Its last part must say so ("skills", "skill",
 * "my-skills"); a hidden first part is allowed only in the shape tools use: ".claude/skills".
 * So neither ".ssh" nor ".config" nor "Library" can be declared a skills folder.
 */
function isSkillDir(value: string): boolean {
  const parts = value.split("/");
  if (parts.length > 3) return false;
  if (parts[0]!.startsWith(".")) return parts.length === 2 && TOOL_FOLDER.test(parts[0]!) && !NEVER.has(parts[0]!.toLowerCase()) && /^skills?$/i.test(parts[1]!);
  return parts.every(isName) && /skills?$/i.test(parts.at(-1)!);
}

function nameList(value: unknown, field: string, check: (item: string) => boolean, what: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST) throw badInput(`${field} must be a list of 1 to ${MAX_LIST} ${what}`);
  const out: string[] = [];
  for (const raw of value) {
    const item = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
    if (!check(item)) throw badInput(`${field}: ${JSON.stringify(raw)} is not allowed (${what})`);
    // The person's disk ignores case: AGENTS.md and agents.md would be the same file.
    if (out.some((seen) => seen.toLowerCase() === item.toLowerCase())) throw badInput(`${field}: ${item} is listed twice`);
    out.push(item);
  }
  return out;
}

/** Says why a CLI place is not acceptable (see Places.cliPathProblem), or null; absent when places are not to be judged. */
type PlaceCheck = ((path: string, kind: "instructions" | "skills") => string | null) | null;

function cliPath(value: unknown, field: string, kind: "instructions" | "skills", placeProblem: PlaceCheck): string {
  if (typeof value !== "string") throw badInput(`${field} must be text`);
  const path = value.trim().replace(/\/+$/, "");
  if (!path || path.length > MAX_PATH || /[\0\r\n]/.test(path)) throw badInput(`${field} is not a usable path`);
  if (!path.startsWith("/") && !path.startsWith("~/")) throw badInput(`${field} must be an absolute path or start with "~/"`);
  const segments = path.split("/").slice(1);
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) throw badInput(`${field} must not contain "..", "." or empty segments`);
  if (segments.some((segment) => segment.toLowerCase() === ".git")) throw badInput(`${field} must not point into .git`);
  if (kind === "instructions" && !/\.md$/i.test(path)) throw badInput(`${field} must be a markdown file (.md)`);
  if (kind === "skills" && !/skills?$/i.test(segments.at(-1)!)) throw badInput(`${field} must be a folder called "skills" or "skill", like ~/.claude/skills`);
  const problem = placeProblem?.(path, kind);
  if (problem) throw badInput(`${field}: ${problem}`);
  return path;
}

/**
 * A whole ContextSettings value from the browser (or the database), checked field by field.
 * `placeProblem` judges where the CLI paths lead; the form of everything is checked regardless.
 */
function parseContextSettings(body: unknown, placeProblem: PlaceCheck): ContextSettings {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
  const input = body as Record<string, unknown>;
  const instructionNames = nameList(input.instructionNames, "instructionNames", isInstructionName, "markdown file names like AGENTS.md, not starting with a dot");
  const skillDirs = nameList(input.skillDirs, "skillDirs", isSkillDir, 'folders like "skills" or ".claude/skills", relative to an agent folder');
  const kbDirs = nameList(input.kbDirs, "kbDirs", isName, "plain folder names, not starting with a dot");
  // One name cannot be two things: a folder that is both a knowledge base and a skills folder would
  // make "which rule lets me touch this file" ambiguous.
  const taken = new Set([...instructionNames, ...skillDirs.map((dir) => dir.split("/")[0]!)].map((name) => name.toLowerCase()));
  for (const name of kbDirs) if (taken.has(name.toLowerCase())) throw badInput(`kbDirs: ${name} is already an instruction name or a skills folder`);
  if (typeof input.scanDepth !== "number" || !Number.isInteger(input.scanDepth) || input.scanDepth < 1 || input.scanDepth > MAX_SCAN_DEPTH) throw badInput(`scanDepth must be a whole number from 1 to ${MAX_SCAN_DEPTH}`);
  const clisInput = input.clis;
  if (!clisInput || typeof clisInput !== "object" || Array.isArray(clisInput)) throw badInput("clis must be an object");
  const clis = {} as ContextSettings["clis"];
  for (const cli of CLI_NAMES) {
    const entry = (clisInput as Record<string, unknown>)[cli];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw badInput(`clis.${cli} must be an object`);
    const { instructions, skills } = entry as Record<string, unknown>;
    clis[cli] = { instructions: cliPath(instructions, `clis.${cli}.instructions`, "instructions", placeProblem), skills: cliPath(skills, `clis.${cli}.skills`, "skills", placeProblem) };
  }
  return { instructionNames, skillDirs, kbDirs, scanDepth: input.scanDepth, clis };
}

export type ContextSettingsStore = ReturnType<typeof createContextSettingsStore>;

export function createContextSettingsStore(db: Db, deps: { places: Places; home: string; log?: (message: string) => void }) {
  const read = db.prepare("SELECT value FROM settings WHERE key = ?");
  const write = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  let cached: ContextSettings | null = null;

  return {
    /**
     * The stored settings; the defaults when none were stored or the stored ones are no longer
     * valid in form. Where the CLI paths lead is not judged here: the scope rule does that each
     * time it uses them, so a place that has gone bad is simply not used — without the person's
     * other settings being thrown away with it.
     */
    get(): ContextSettings {
      if (cached) return cached;
      const row = read.get(KEY) as { value: string } | undefined;
      if (row) {
        try {
          return (cached = parseContextSettings(JSON.parse(row.value), null));
        } catch (err) {
          deps.log?.(`the stored context settings are not usable (${(err as { reason?: string }).reason ?? (err as Error).message}); using the defaults`);
        }
      }
      return (cached = DEFAULT_CONTEXT_SETTINGS);
    },
    /**
     * Stores new settings. A CLI path that is being changed must lead somewhere acceptable —
     * judged by where it really is: "~/x", "/Users/me/x" and a link to it are one place. Paths
     * left as they are do not stand in the way of saving something else.
     */
    set(body: unknown): ContextSettings {
      const current = this.get();
      const unchanged = new Set(CLI_NAMES.flatMap((cli) => [current.clis[cli].instructions, current.clis[cli].skills]));
      const settings = parseContextSettings(body, (path, kind) => (unchanged.has(path) ? null : deps.places.cliPathProblem(expandHome(path, deps.home), kind)));
      write.run(KEY, JSON.stringify(settings));
      return (cached = settings);
    },
  };
}

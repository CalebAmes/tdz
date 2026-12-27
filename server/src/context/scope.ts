// The scope rule: the one place that decides whether TDZ may read or write a path.
//
// TDZ edits the person's own files where they are, so its file API must not become a way to read
// or write anything else on the machine — whatever a request asks for, and whatever links lie on
// the way. A path is "in scope" only when it is (shared/api.ts, "What TDZ may read or write"):
//
//   1. an instruction file directly in a folder that is an agent root, below one, or on the
//      walk-up chain above one;
//   2. inside a skill folder of such a folder;
//   3. inside a knowledge-base folder of such a folder, or inside a registered stand-alone one;
//   4. a CLI's global instructions file, or inside a CLI's global skills folder.
//
// The rule is applied twice: to the path as given, and to what it really is once links are
// followed (CLAUDE.md → AGENTS.md is fine; CLAUDE.md → ~/.ssh/id_rsa is not). For the second
// check the anchors (roots, knowledge bases, the home directory, the CLI folders) are resolved
// too, so a root that is reached through a link still works.
//
// The anchors themselves come from the person's settings; which places may be an anchor at all
// is places.ts. The roots and knowledge bases handed in here have passed it; the CLI places are
// checked here, every time — what they lead to can change after they were saved, and saving the
// settings checks only what was changed.
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { ContextSettings } from "../../../shared/api.ts";
import { locationOf, realPathOf } from "../disk.ts";
import { badInput } from "../errors.ts";
import { expandHome, isInside } from "../paths.ts";
import { hasContext } from "./folder.ts";
import type { Places } from "./places.ts";
import { CLI_NAMES } from "./settings.ts";

const MAX_PATH_CHARS = 4096;
const MAX_NAME_BYTES = 255;
/** Why a path could not be resolved, in words. */
const NOT_FOLLOWED: Record<string, string> = {
  ENOTDIR: "a file is where one of its folders should be",
  ELOOP: "its links lead in a circle",
  EACCES: "a folder on the way cannot be opened",
  ENAMETOOLONG: "a name in it is too long",
};

export type ScopeKind =
  | "instructions" // rule 1
  | "skill" // rule 2 — `container` is the skill folder
  | "kb" // rule 3 — `container` is the knowledge-base folder
  | "global-instructions" // rule 4
  | "global-skill"; // rule 4 — `container` is the skill folder inside the CLI's skills folder (or that folder itself)

export type ScopeMatch = {
  kind: ScopeKind;
  /** The folder that bounds the match: the agent folder for instructions, the skill folder, the knowledge-base folder. */
  container: string;
};

/** A path that passed: as given, what it really is, and which rule let each of them in. */
export type InScope = { path: string; real: string; given: ScopeMatch; actual: ScopeMatch };

/** The places the rule is anchored to, either as configured or as they really are on disk. */
type World = {
  roots: string[];
  standaloneKbs: string[];
  home: string;
  globalInstructions: string[];
  globalSkills: string[];
};

/** The rule with its anchors resolved once: for answering many questions about one moment (a listing). */
export type ScopeReader = {
  /** Is this real path (links already followed) in scope? */
  inScope(real: string): boolean;
  /** Which rule lets this real path in, if any. */
  match(real: string): ScopeMatch | null;
  /** Is `dir` (as written) an agent root, below one, or on the walk-up chain above one? */
  isContextFolder(dir: string): boolean;
  /** The folders above `root` that belong to its cascade, nearest first. */
  chainAbove(root: string): string[];
};

export type ScopeDeps = {
  settings: () => ContextSettings;
  /** Registered agent roots (absolute paths). */
  roots: () => string[];
  /** Registered stand-alone knowledge bases (absolute paths). */
  standaloneKbs: () => string[];
  places: Places;
  home: string;
};

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A path that cannot be resolved (missing folders are fine; loops and unreadable ones are not) stays as it is. */
function realOrSame(path: string): string {
  try {
    return realPathOf(path);
  } catch {
    return path;
  }
}

export type Scope = ReturnType<typeof createScope>;

export function createScope(deps: ScopeDeps) {
  function worlds(): { given: World; actual: World } {
    const settings = deps.settings();
    // A CLI place that has come to lead somewhere it may not (its folder replaced by a link into ~/.ssh, say) is no anchor.
    const instructions = CLI_NAMES.map((cli) => expandHome(settings.clis[cli].instructions, deps.home)).filter((path) => deps.places.cliPathProblem(path, "instructions") === null);
    const skills = CLI_NAMES.map((cli) => expandHome(settings.clis[cli].skills, deps.home)).filter((path) => deps.places.cliPathProblem(path, "skills") === null);
    const roots = deps.roots();
    const standaloneKbs = deps.standaloneKbs();
    return {
      given: { roots, standaloneKbs, home: deps.home, globalInstructions: instructions, globalSkills: skills },
      actual: {
        roots: roots.map(realOrSame),
        standaloneKbs: standaloneKbs.map(realOrSame),
        home: realOrSame(deps.home),
        // The file itself is not resolved: a global CLAUDE.md that is a link must lead somewhere in scope like any other.
        globalInstructions: instructions.map((path) => join(realOrSame(dirname(path)), basename(path))),
        globalSkills: skills.map(realOrSame),
      },
    };
  }

  /**
   * The folders above `root` that belong to its cascade, nearest first: each next folder up as
   * long as it has instructions or skills of its own. The walk stops before the home directory —
   * home itself is never a level, so nothing directly in it (dot-files, other programs' folders)
   * can come into scope this way — and, for a root outside the home directory, before the top of the disk.
   */
  function chainAbove(root: string, world: Pick<World, "home">): string[] {
    const chain: string[] = [];
    for (let dir = dirname(root); dirname(dir) !== dir; dir = dirname(dir)) {
      if (isInside(dir, world.home)) break; // the home directory, or a folder above it
      if (!hasContext(dir, deps.settings())) break;
      chain.push(dir);
    }
    return chain;
  }

  /** Is `dir` a folder whose context TDZ shows: a root, below one, or on the walk-up chain above one? */
  function isContextFolder(dir: string, world: World): boolean {
    if (world.roots.some((root) => isInside(root, dir))) return true;
    return world.roots.some((root) => isInside(dir, root) && chainAbove(root, world).includes(dir));
  }

  /** Which rule, if any, lets `path` in — judged by the path's text alone, against `world`. */
  function classify(path: string, world: World): ScopeMatch | null {
    const segments = path.split(sep).slice(1);
    // TDZ has no business inside a repository's own bookkeeping, wherever it lies.
    if (segments.some((segment) => sameName(segment, ".git"))) return null;
    const settings = deps.settings();

    if (world.globalInstructions.includes(path)) return { kind: "global-instructions", container: dirname(path) };
    for (const skills of world.globalSkills) {
      if (!isInside(skills, path)) continue;
      const inside = path.slice(skills.length + 1).split(sep);
      return { kind: "global-skill", container: path === skills ? skills : join(skills, inside[0]!) };
    }
    for (const kb of world.standaloneKbs) if (isInside(kb, path)) return { kind: "kb", container: kb };

    // Rules 2 and 3: the outermost skills or knowledge-base folder on the path, if the folder holding it counts.
    for (let at = 0; at < segments.length; at++) {
      const holder = sep + segments.slice(0, at).join(sep);
      if (settings.kbDirs.some((name) => sameName(name, segments[at]!))) {
        if (isContextFolder(holder, world)) return { kind: "kb", container: join(holder, segments[at]!) };
      }
      for (const skillDir of settings.skillDirs) {
        const parts = skillDir.split("/");
        // …/<skills folder>/<skill>[/…]: the skills folder alone is not inside any skill.
        if (segments.length <= at + parts.length || !parts.every((part, index) => sameName(part, segments[at + index]!))) continue;
        if (isContextFolder(holder, world)) return { kind: "skill", container: join(holder, ...segments.slice(at, at + parts.length + 1)) };
      }
    }
    // Rule 1.
    const name = segments.at(-1) ?? "";
    if (settings.instructionNames.some((known) => sameName(known, name)) && isContextFolder(dirname(path), world)) return { kind: "instructions", container: dirname(path) };
    return null;
  }

  /** The path from a request as a clean absolute path, or a refusal. */
  function parse(value: unknown): string {
    if (typeof value !== "string" || value === "") throw badInput("a path is required");
    if (value.includes("\0")) throw badInput("the path has a NUL character in it");
    if (value.length > MAX_PATH_CHARS) throw badInput("the path is too long");
    if (!isAbsolute(value) || resolve(value) !== value) throw badInput('the path must be absolute and plain: no "..", "." or doubled or trailing "/"');
    if (value.split(sep).some((segment) => Buffer.byteLength(segment) > MAX_NAME_BYTES)) throw badInput("a name in the path is too long");
    return value;
  }

  const refusal = (path: string, real?: string) =>
    badInput(
      real === undefined || real === path
        ? `${path} is not something TDZ may touch: not an instruction file, a skill or a knowledge base of one of your agent folders`
        : `${path} leads to ${real}, which is outside your agent folders, skills and knowledge bases`,
    );

  return {
    reader(): ScopeReader {
      const { given, actual } = worlds();
      return {
        inScope: (real) => classify(real, actual) !== null,
        match: (real) => classify(real, actual),
        isContextFolder: (dir) => isContextFolder(dir, given),
        chainAbove: (root) => chainAbove(root, given),
      };
    },

    /**
     * The check. Throws a 400 with a reason unless `value` is an absolute path in scope both as
     * written and as resolved. With `followLast: false` the last name is not followed — for
     * removing or creating a link, which is about the name, not about what it points to.
     */
    check(value: unknown, options: { followLast?: boolean } = {}): InScope {
      const path = parse(value);
      const { given, actual } = worlds();
      const givenMatch = classify(path, given);
      if (!givenMatch) throw refusal(path);
      let real: string;
      try {
        real = options.followLast === false ? locationOf(path) : realPathOf(path);
      } catch (err) {
        throw badInput(`${path} cannot be used: ${NOT_FOLLOWED[(err as NodeJS.ErrnoException).code ?? ""] ?? "it cannot be followed to a real file"}`);
      }
      const actualMatch = classify(real, actual);
      if (!actualMatch) throw refusal(path, real);
      return { path, real, given: givenMatch, actual: actualMatch };
    },
  };
}

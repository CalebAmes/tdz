// Where agent context may live at all. The scope rule trusts its anchors — the agent roots, the
// stand-alone knowledge bases, the places the CLIs keep their user-level files — so what may
// become an anchor is decided here, on what a path really is (links followed), not on how it was
// typed: inside the home directory, never the home directory itself, never where keys and
// credentials are, never TDZ's own code or data.
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { realPathOf } from "../disk.ts";
import { displayPath, isInside } from "../paths.ts";

export type PlacesDeps = {
  home: string;
  /** TDZ's own folder (its code) and its data directory. */
  tdzRoot: string;
  dataDir: string;
  /** Config "allowOutsideHome": agent roots and knowledge bases may also be outside the home directory (an external disk). */
  allowOutsideHome: boolean;
};

/** Folders of the home directory that hold keys and credentials: nothing of TDZ's ever points into them. */
const SENSITIVE = [".ssh", ".gnupg", ".aws", ".kube", ".docker", join("Library", "Keychains")];
/** Never an agent root or a knowledge base, wherever the home directory is. */
const SYSTEM = ["/etc", "/usr", "/var", "/proc", "/dev", "/sys", "/bin", "/sbin", "/System", "/Library", "/private"];
/** The one part of TDZ's own folder that may hold agents: the examples it ships. */
const EXAMPLES = "examples";

function realOrSame(path: string): string {
  try {
    return realPathOf(path);
  } catch {
    return path;
  }
}

/** isInside for refusals: ignoring case, as a case-insensitive disk would (refusing too much is the safe mistake). */
const within = (parent: string, child: string) => isInside(parent.toLowerCase(), child.toLowerCase());

export type Places = ReturnType<typeof createPlaces>;

export function createPlaces(deps: PlacesDeps) {
  /** TDZ's own places and the home directory as they really are now. */
  const own = () => ({ home: realOrSame(deps.home), repo: realOrSame(deps.tdzRoot), data: realOrSame(deps.dataDir) });
  const shown = (path: string) => displayPath(path, deps.home);

  /** Reasons that hold for every kind of anchor; `real` is a resolved absolute path. */
  function commonProblem(real: string): string | null {
    const { home, repo, data } = own();
    if (within(data, real)) return "it is inside TDZ's data folder";
    if (within(real, repo)) return "TDZ's own folder is (inside) it";
    if (within(repo, real) && !within(join(repo, EXAMPLES), real)) return "it is inside TDZ's own folder";
    if (within(real, data)) return "TDZ's data folder is inside it";
    for (const name of SENSITIVE) {
      if (within(join(home, name), real)) return `${shown(join(home, name))} holds keys and credentials; TDZ stays out of it`;
    }
    return null;
  }

  return {
    /**
     * Why the folder at `path` may not be an agent root or a stand-alone knowledge base; null when
     * it may. Inside the home directory (not the home directory itself, not one of its hidden
     * folders); with allowOutsideHome also elsewhere, except system folders.
     */
    folderProblem(path: string): string | null {
      if (!isAbsolute(path)) return "not an absolute path";
      const real = realOrSame(path);
      const { home } = own();
      if (real === sep) return '"/" is the whole disk; pick the folder your agents are in';
      if (within(real, home)) return "the home directory itself (or a folder above it) is too much; pick the folder your agents are in";
      const common = commonProblem(real);
      if (common) return common;
      if (isInside(home, real)) {
        const first = real.slice(home.length + 1).split(sep)[0]!;
        if (first.startsWith(".") && real === join(home, first)) return `${shown(real)} is a hidden folder of the home directory (settings of other programs); pick a folder of your own`;
        return null;
      }
      if (!deps.allowOutsideHome) return `${real} is outside the home directory (to allow that, set "allowOutsideHome": true in tdz.config.json)`;
      const system = SYSTEM.find((dir) => within(dir, real));
      return system ? `${system} is a system folder` : null;
    },

    /**
     * Why `path` (absolute, "~" already expanded) may not be where a CLI keeps its user-level
     * instructions file or its skills folder; null when it may: strictly inside the home directory,
     * at least two folders deep, whatever links say. A skills folder is judged by what it really is
     * (and must really be called "…skills" or "…skill"). An instructions file is
     * judged by where it sits — the folder it is in resolved, the file's own link not followed:
     * what such a link leads to is the scope rule's business when the file is opened.
     */
    cliPathProblem(path: string, kind: "instructions" | "skills"): string | null {
      if (!isAbsolute(path)) return "not an absolute path";
      const real = kind === "skills" ? realOrSame(path) : join(realOrSame(dirname(path)), basename(path));
      const { home } = own();
      if (real === home || !isInside(home, real)) return "it must be inside the home directory";
      // In a folder of the CLI's own (~/.claude/skills, ~/.config/opencode/AGENTS.md), never directly in the home
      // directory: "~/.config" as "a skills folder" would turn every other program's settings into skill files.
      if (real.slice(home.length + 1).split(sep).length < 2) return "it must be at least two folders below the home directory, like ~/.claude/skills";
      if (kind === "skills" && !/skills?$/i.test(basename(real))) return `a skills folder is called "skills" or "skill" (this one is really ${shown(real)})`;
      if (kind === "instructions" && !/\.md$/i.test(real)) return "it must be a markdown file (.md)";
      return commonProblem(real);
    },
  };
}

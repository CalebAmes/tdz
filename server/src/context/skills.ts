// Skills: creating one in a folder's skills folder, copying one to another folder, and moving one
// to the trash. Where the skills folder of a level is follows what that level (or its root) already does.
import { symlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Skill } from "../../../shared/api.ts";
import { copyTree, createFile, isDir, lstatOrNull, makeDirs } from "../disk.ts";
import type { Trash } from "../disk.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { frontMatterValue } from "../frontmatter.ts";
import { displayPath, expandHome, isInside } from "../paths.ts";
import { diskFailure } from "./files.ts";
import { describeSkill, findSkills, findSkillsIn, SKILL_FILE } from "./folder.ts";
import type { Roots } from "./roots.ts";
import type { InScope, Scope } from "./scope.ts";
import { planNewSkill } from "./skill-plan.ts";
import { CLI_NAMES } from "./settings.ts";
import type { ContextSettingsStore } from "./settings.ts";

const SKILL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const DESCRIPTION_MAX = 500;

export type SkillsDeps = {
  scope: Scope;
  settings: ContextSettingsStore;
  roots: Roots;
  trash: Trash;
  home: string;
  changed: () => void;
};

function skillTemplate(name: string, description: string): string {
  return `---
name: ${frontMatterValue(name)}
description: ${frontMatterValue(description || `What the ${name} skill is for`)}
---

# ${name}

Describe when this skill applies and what to do, step by step. The agent reads this file when the
skill seems relevant to what it has been asked; other files in this folder can be referred to from here.
`;
}

function parseBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
  return body as Record<string, unknown>;
}

function parseSkillName(value: unknown): string {
  if (typeof value !== "string" || !SKILL_NAME.test(value)) throw badInput('skill name: letters, digits, "-" and "_" only, 1–64 characters');
  return value;
}

export type Skills = ReturnType<typeof createSkills>;

export function createSkills(deps: SkillsDeps) {
  const { scope, trash, home } = deps;
  const shown = (path: string) => displayPath(path, home);

  /** Where new skills of a level go: the skills folder, its name as the level shows it, the links to make with a first one, and the level's folder when it is an agent folder (not a CLI's user level). */
  type Destination = { skillsDir: string; via: string; links: { at: string; target: string }[]; levelDir: string | null };

  function skillsFolderOf(levelDirValue: unknown, viaValue: unknown): Destination {
    if (typeof levelDirValue !== "string" || !isAbsolute(levelDirValue) || resolve(levelDirValue) !== levelDirValue) throw badInput("levelDir must be an absolute, plain path");
    if (viaValue !== undefined && viaValue !== null && typeof viaValue !== "string") throw badInput("via must be text");
    const levelDir = levelDirValue;
    const settings = deps.settings.get();
    const reader = scope.reader();

    // A CLI's user level: its skills folder is where the settings say, under whatever name.
    for (const cli of CLI_NAMES) {
      if (dirname(expandHome(settings.clis[cli].instructions, home)) !== levelDir) continue;
      const skillsDir = expandHome(settings.clis[cli].skills, home);
      const via = isInside(levelDir, skillsDir) ? relative(levelDir, skillsDir).split(sep).join("/") : skillsDir;
      if (typeof viaValue === "string" && viaValue !== via) throw badInput(`via: ${cli} keeps its skills in ${via}`);
      // The CLI's own folder is never created: when it is missing, that CLI is not in use here.
      if (!isDir(dirname(skillsDir))) throw wrongState(`${shown(dirname(skillsDir))} does not exist; ${cli} does not seem to be set up on this machine`);
      return { skillsDir, via, links: [], levelDir: null };
    }

    if (!reader.isContextFolder(levelDir)) throw badInput(`${levelDir} is not one of your agent folders`);
    if (!isDir(levelDir)) throw notFound("folder");
    if (typeof viaValue === "string" && !settings.skillDirs.includes(viaValue)) throw badInput(`via must be one of: ${settings.skillDirs.join(", ")}`);
    const plan = planNewSkill(levelDir, deps.roots.containing(levelDir)?.path ?? null, settings, typeof viaValue === "string" ? viaValue : undefined);
    return { skillsDir: join(levelDir, plan.via), via: plan.via, links: plan.links.map((link) => ({ at: join(levelDir, link.name), target: link.target })), levelDir };
  }

  /**
   * After a level got its first skills folder: the other names of the root's skills folder, here
   * too (see planNewSkill). A convenience — the skill exists whether or not a link could be made,
   * and nothing is ever overwritten.
   */
  function makeLinks(destination: Destination): void {
    for (const { at, target } of destination.links) {
      try {
        if (lstatOrNull(at)) continue;
        makeDirs(dirname(at));
        symlinkSync(target, at);
      } catch {
        // not made
      }
    }
  }

  /** The place a new skill folder would be, scope-checked through its future SKILL.md; 409 when something is there. */
  function newSkillDir(skillsDir: string, name: string): string {
    const target = scope.check(join(skillsDir, name, SKILL_FILE));
    const dir = dirname(target.real);
    if (lstatOrNull(dir)) throw wrongState(`a skill called ${name} already exists in ${shown(skillsDir)}`);
    return dir;
  }

  /** The skill just made, as its level lists it — under every skills folder of the level that leads to it. */
  function describe(realDir: string, name: string, { skillsDir, via, levelDir }: Destination): Skill {
    const reader = scope.reader();
    const listed = levelDir === null ? findSkillsIn([{ via, path: skillsDir }]) : findSkills(levelDir, deps.settings.get());
    return describeSkill(listed.find((skill) => skill.dir === realDir) ?? { name, dir: realDir, via: [via] }, { home, inScope: reader.inScope });
  }

  const isGlobalSkillsFolder = (path: string) => CLI_NAMES.some((cli) => expandHome(deps.settings.get().clis[cli].skills, home) === path);

  /** A skill folder named in a request: in scope, and the skill folder itself — not something inside one, not a whole skills folder. */
  function skillFolder(value: unknown, followLast: boolean): InScope {
    const target = scope.check(value, { followLast });
    const { kind, container } = target.given;
    if ((kind !== "skill" && kind !== "global-skill") || container !== target.path || isGlobalSkillsFolder(target.path)) throw badInput(`${target.path} is not a skill folder`);
    return target;
  }

  return {
    /** Creates <skills folder>/<name>/SKILL.md from a template. */
    create(body: unknown): Skill {
      const input = parseBody(body);
      const name = parseSkillName(input.name);
      if (input.description !== undefined && typeof input.description !== "string") throw badInput("description must be text");
      const description = (input.description ?? "").trim().replace(/\s+/g, " ").slice(0, DESCRIPTION_MAX);
      const destination = skillsFolderOf(input.levelDir, input.via);
      const { skillsDir } = destination;
      const dir = newSkillDir(skillsDir, name);
      try {
        makeDirs(dir);
        createFile(join(dir, SKILL_FILE), skillTemplate(name, description));
      } catch (err) {
        throw diskFailure(err, `could not create the skill in ${shown(skillsDir)}`);
      }
      makeLinks(destination);
      deps.changed();
      return describe(dir, name, destination);
    },

    /** Copies a skill folder as it is (links inside stay links) into another level's skills folder. */
    copy(body: unknown): Skill {
      const input = parseBody(body);
      const from = skillFolder(input.from, true);
      if (!isDir(from.real)) throw notFound("skill");
      const name = parseSkillName(basename(from.path));
      const destination = skillsFolderOf(input.toLevelDir, input.via);
      const { skillsDir } = destination;
      const dir = newSkillDir(skillsDir, name);
      if (isInside(from.real, dir)) throw badInput("a skill cannot be copied into itself");
      try {
        makeDirs(dirname(dir));
        copyTree(from.real, dir);
      } catch (err) {
        throw diskFailure(err, `could not copy the skill to ${shown(skillsDir)}`);
      }
      makeLinks(destination);
      deps.changed();
      return describe(dir, name, destination);
    },

    /** The whole skill folder goes to the trash. A skill that is a link: only the link goes, what it points to stays. */
    remove(value: unknown): void {
      const target = skillFolder(value, false);
      const found = lstatOrNull(target.real);
      if (!found) throw notFound("skill");
      if (!found.isSymbolicLink() && !found.isDirectory()) throw badInput(`${target.path} is not a skill folder`);
      try {
        trash.put(target.real);
      } catch (err) {
        throw diskFailure(err, `could not move ${shown(target.path)} to the trash`);
      }
      deps.changed();
    },
  };
}

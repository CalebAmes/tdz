// Where a new skill of an agent folder goes, and which links are made with it — worked out in
// one place, so that what the cascade announces (ContextLevel.newSkill) is what creating does.
import { readlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ContextLevel, ContextSettings } from "../../../shared/api.ts";
import { isDir, lstatOrNull, realPathOf } from "../disk.ts";

export type NewSkillPlan = ContextLevel["newSkill"];

/**
 * For a new skill in `levelDir` (an agent folder; `rootDir` is its root, null for a folder above
 * one). The skills folder: the one asked for, else the one the folder already has, else the one
 * its root has, else the first name in the settings.
 *
 * The links: when this will be the folder's FIRST skills folder, the other names under which the
 * root reaches ITS skills folder through relative links (".claude/skills → ../skills") are made
 * here too, with the same text — otherwise the CLIs that find the root's skills that way would
 * not find these. Only links that, here, lead to the new skills folder; never over anything.
 */
export function planNewSkill(levelDir: string, rootDir: string | null, settings: ContextSettings, asked?: string): NewSkillPlan {
  const used = (dir: string) => settings.skillDirs.find((name) => isDir(join(dir, name)));
  const via = asked ?? used(levelDir) ?? (rootDir ? used(rootDir) : undefined) ?? settings.skillDirs[0]!;
  const links: NewSkillPlan["links"] = [];
  const first = !settings.skillDirs.some((name) => lstatOrNull(join(levelDir, name)));
  if (!first || rootDir === null || rootDir === levelDir) return { via, links };
  let rootSkills: string;
  try {
    rootSkills = realPathOf(join(rootDir, via));
  } catch {
    return { via, links };
  }
  for (const name of settings.skillDirs) {
    const atRoot = join(rootDir, name);
    const here = join(levelDir, name);
    if (name === via || !lstatOrNull(atRoot)?.isSymbolicLink()) continue;
    if (lstatOrNull(dirname(here))?.isSymbolicLink()) continue; // its folder (".claude") is itself a link to somewhere: not ours to fill
    try {
      const target = readlinkSync(atRoot);
      // The root's link must lead to the root's skills folder, and the same text here to this folder's.
      if (!isAbsolute(target) && realPathOf(atRoot) === rootSkills && resolve(dirname(here), target) === join(levelDir, via)) links.push({ name, target });
    } catch {
      // a link that cannot be read or followed is not one to copy
    }
  }
  return { via, links };
}

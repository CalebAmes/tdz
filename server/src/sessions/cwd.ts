import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { badInput } from "../errors.ts";
import { expandHome } from "../paths.ts";

/** The folder a session starts in, as typed ("~/x" allowed) → its real absolute path. It must exist. */
export function resolveCwd(value: unknown, home?: string): string {
  if (typeof value !== "string" || !value.trim()) throw badInput("a folder is required");
  const typed = value.trim();
  const expanded = expandHome(typed, home);
  if (!isAbsolute(expanded)) throw badInput('the folder must be an absolute path or start with "~"');
  let real: string;
  try {
    // .native asks the OS, so on a case-insensitive disk (macOS) the folder comes back in its
    // on-disk spelling however it was typed — one remembered location, not one per spelling.
    real = realpathSync.native(expanded);
  } catch {
    throw badInput(`folder does not exist: ${typed}`);
  }
  if (!statSync(real).isDirectory()) throw badInput(`not a folder: ${typed}`);
  return real;
}

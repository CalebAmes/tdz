// Folder-name completion for the "where to start" box. It answers with directory names only —
// never file names, never contents — and only for the one directory being typed into.
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { DirListing } from "../../shared/api.ts";
import { displayPath } from "./paths.ts";

const MAX_ENTRIES = 50;

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory(); // follows symlinks: a link to a folder counts
  } catch {
    return false;
  }
}

/**
 * Works like Tab in a shell: everything up to the last "/" is the directory to look in, what
 * follows is the beginning of a name. "~/pro" lists the folders in ~ starting with "pro";
 * "~/projects/" lists the folders inside ~/projects. An empty path means "~/".
 * Matching ignores case (phone keyboards capitalise).
 */
export function listDirs(typedRaw: string, home = homedir()): DirListing {
  const typed = typedRaw === "" || typedRaw === "~" ? "~/" : typedRaw;
  // Plain text surgery rather than path functions: those would normalise away the trailing "/" or
  // "." that says what is being typed.
  const expanded = typed.startsWith("~/") ? home + typed.slice(1) : typed;
  const nothing: DirListing = { dir: null, display: null, entries: [], exists: false, home };
  if (!isAbsolute(expanded) || expanded.includes("\0")) return nothing;

  const cut = expanded.lastIndexOf("/");
  const dir = resolve(expanded.slice(0, cut) || "/");
  const fragment = expanded.slice(cut + 1);
  const exists = isDirectory(expanded);
  if (!isDirectory(dir)) return { ...nothing, exists };

  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    names = []; // not readable: nothing to suggest
  }
  const wanted = fragment.toLowerCase();
  const entries = names
    .filter((name) => name.toLowerCase().startsWith(wanted) && (fragment.startsWith(".") || !name.startsWith(".")))
    .sort((a, b) => a.localeCompare(b))
    .filter((name) => isDirectory(join(dir, name)))
    .slice(0, MAX_ENTRIES)
    .map((name) => {
      const path = join(dir, name);
      return { name, path, display: displayPath(path, home) };
    });
  return { dir, display: displayPath(dir, home), entries, exists, home };
}

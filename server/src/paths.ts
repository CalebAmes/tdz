// Paths as the person types and reads them: "~" stands for the home directory.
import { homedir } from "node:os";
import { join, sep } from "node:path";

/** "~" → home, "~/x" → home/x; anything else unchanged. ("~user" is not supported.) */
export function expandHome(path: string, home = homedir()): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return path;
}

/** The reverse, for display: /Users/me/x → ~/x. */
export function displayPath(path: string, home = homedir()): string {
  if (path === home) return "~";
  const prefix = home.endsWith(sep) ? home : home + sep;
  return path.startsWith(prefix) ? "~/" + path.slice(prefix.length) : path;
}

/** True when `child` is `parent` or lies inside it. Both must already be absolute and normalised. */
export function isInside(parent: string, child: string): boolean {
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child === parent || child.startsWith(prefix);
}

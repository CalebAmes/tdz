// Reading "git worktree list --porcelain".

export type ListedWorktree = {
  path: string;
  /** Full commit id; "" for a bare repository's entry. */
  head: string;
  /** Short branch name; null when detached or bare. */
  branch: string | null;
  bare: boolean;
  locked: boolean;
  /** Git considers it gone (its folder is missing). */
  prunable: boolean;
};

/**
 * One entry per worktree, the main one first (git's order). Each entry is a block of
 * "label value" lines ended by an empty line; labels this does not know are skipped, so a newer
 * git that says more still parses.
 */
export function parseWorktreeList(text: string): ListedWorktree[] {
  const entries: ListedWorktree[] = [];
  let current: ListedWorktree | null = null;
  for (const line of text.split("\n")) {
    if (line === "") {
      current = null;
      continue;
    }
    const space = line.indexOf(" ");
    const label = space < 0 ? line : line.slice(0, space);
    const value = space < 0 ? "" : line.slice(space + 1);
    if (label === "worktree") {
      current = { path: value, head: "", branch: null, bare: false, locked: false, prunable: false };
      entries.push(current);
    } else if (!current) continue;
    else if (label === "HEAD") current.head = /^0+$/.test(value) ? "" : value; // all zeros: a branch without a commit yet
    else if (label === "branch") current.branch = value.replace(/^refs\/heads\//, "");
    else if (label === "bare") current.bare = true;
    else if (label === "locked") current.locked = true;
    else if (label === "prunable") current.prunable = true;
  }
  return entries;
}

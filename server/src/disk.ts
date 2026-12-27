// How TDZ touches the person's own files: look without following, resolve what a path really
// names, save without ever leaving half a file, create with the modes people's own tools use, and
// move rather than delete. Everything that writes outside TDZ's data directory goes through here.
import { accessSync, chmodSync, closeSync, constants, copyFileSync, fchmodSync, lstatSync, lutimesSync, mkdirSync, openSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { randomId } from "./ids.ts";

// The server runs with a private umask (files 0600, folders 0700: terminal logs, the database).
// What it creates among the person's files must look like what they would have made by hand.
export const NEW_FILE_MODE = 0o644;
export const NEW_DIR_MODE = 0o755;
const MAX_LINK_HOPS = 40;

/**
 * Something TDZ will not do to a file although the operating system would let it — overwrite a
 * file its owner made read-only, open a pipe, half-move a folder. The message is for the person.
 */
export class DiskRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiskRefusal";
  }
}

function canAccess(path: string, mode: number): boolean {
  try {
    accessSync(path, mode);
    return true;
  } catch {
    return false;
  }
}

/** lstat (the thing itself, not what a link points to), or null when nothing is there. */
export function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** stat (links followed), or null when nothing is there or the link leads nowhere. */
export function statOrNull(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

export const isDir = (path: string) => statOrNull(path)?.isDirectory() === true;

/**
 * Where `path` really is once every link on the way is followed — also for a path that does not
 * exist yet: the existing part is resolved by the OS (so on a case-insensitive disk it comes back
 * in its on-disk spelling) and the rest is appended. A link whose target is missing is followed by
 * hand, because writing to it would create that target. Throws for loops and unreadable folders.
 */
export function realPathOf(path: string, hops = 0): string {
  try {
    return realpathSync.native(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const parent = dirname(path);
  if (parent === path) return path;
  const here = join(realPathOf(parent, hops), basename(path));
  if (lstatOrNull(here)?.isSymbolicLink()) {
    if (hops >= MAX_LINK_HOPS) throw new Error(`too many links: ${path}`);
    return realPathOf(resolve(dirname(here), readlinkSync(here)), hops + 1);
  }
  return here;
}

/**
 * A path as the place it names: the folder it is in resolved, its own name kept — for working on
 * a name itself (removing or creating a link) rather than on what a link points to. Throws like realPathOf.
 */
export function locationOf(path: string): string {
  return join(realPathOf(dirname(path)), basename(path));
}

/**
 * Replaces the content of `real` (a real path, not a link) so that a crash leaves either the old
 * file or the new one: a temp file beside it, then rename. An existing file keeps its permission
 * bits; a new one gets 0644.
 */
export function writeFileAtomic(real: string, content: string): void {
  const existing = statOrNull(real);
  if (existing && !existing.isFile()) throw new DiskRefusal("it is not a regular file");
  // Replacing a file needs only a writable folder; a file its owner made read-only is to stay as it is all the same.
  if (existing && !canAccess(real, constants.W_OK)) throw new DiskRefusal("the file is read-only");
  const mode = (existing?.mode ?? NEW_FILE_MODE) & 0o7777;
  const temp = join(dirname(real), `.tdz-${randomId(8)}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(temp, "wx", 0o600);
    writeFileSync(fd, content);
    fchmodSync(fd, mode); // explicit: open() would have applied the umask
    closeSync(fd);
    fd = null;
    renameSync(temp, real);
  } catch (err) {
    if (fd !== null) closeSync(fd);
    rmSync(temp, { force: true });
    throw err;
  }
}

/** Creates the file at `path` (0644) with `content`; fails when anything is already there. */
export function createFile(path: string, content: string): void {
  const fd = openSync(path, "wx", NEW_FILE_MODE);
  try {
    writeFileSync(fd, content);
    fchmodSync(fd, NEW_FILE_MODE);
  } finally {
    closeSync(fd);
  }
}

/** Creates `dir` and whatever is missing above it, each new folder 0755. Folders that exist are left as they are. */
export function makeDirs(dir: string): void {
  const missing: string[] = [];
  for (let level = dir; !lstatOrNull(level) && dirname(level) !== level; level = dirname(level)) missing.unshift(level);
  for (const level of missing) {
    mkdirSync(level);
    chmodSync(level, NEW_DIR_MODE);
  }
}

/**
 * Copies a file, a link or a whole folder to `to` (which must not exist). Links are copied as
 * links, never followed; files and folders keep the permission bits and modification times of
 * their originals — the library's own recursive copy would let the server's private umask strip
 * the former. Pipes, sockets and devices are never opened: they are left out.
 */
export function copyTree(from: string, to: string): void {
  const source = lstatSync(from);
  if (source.isSymbolicLink()) {
    symlinkSync(readlinkSync(from), to);
    lutimesSync(to, source.atimeMs / 1000, source.mtimeMs / 1000);
  } else if (source.isDirectory()) {
    mkdirSync(to);
    for (const name of readdirSync(from)) copyTree(join(from, name), join(to, name));
    chmodSync(to, source.mode & 0o7777); // after the contents: a read-only folder must still take them
    utimesSync(to, source.atimeMs / 1000, source.mtimeMs / 1000); // as numbers: a Date would round to whole milliseconds
  } else if (source.isFile()) {
    copyFileSync(from, to, constants.COPYFILE_EXCL);
    chmodSync(to, source.mode & 0o7777);
    utimesSync(to, source.atimeMs / 1000, source.mtimeMs / 1000); // as numbers: a Date would round to whole milliseconds
  }
}

/**
 * What would keep the tree at `path` from being copied completely and then removed — looked for
 * before anything is touched, so that a move to another disk either happens or does not.
 */
function moveObstacle(path: string): string | null {
  const found = lstatSync(path);
  if (found.isSymbolicLink()) return null;
  if (found.isDirectory()) {
    if (!canAccess(path, constants.R_OK | constants.W_OK | constants.X_OK)) return `the folder ${path} is read-only or closed`;
    for (const name of readdirSync(path)) {
      const inside = moveObstacle(join(path, name));
      if (inside) return inside;
    }
    return null;
  }
  if (!found.isFile()) return `${path} is a pipe, socket or device`;
  return canAccess(path, constants.R_OK) ? null : `${path} cannot be read`;
}

/**
 * rename — and when the two places are on different disks, a copy followed by removing the
 * original, only after the copy succeeded and only when everything can be removed (checked
 * first). Links are moved as links, never followed. `to` must not exist.
 */
export function moveAnywhere(from: string, to: string): void {
  if (lstatOrNull(to)) throw new Error(`refusing to move ${from} over ${to}`);
  try {
    renameSync(from, to);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
  }
  const obstacle = canAccess(dirname(from), constants.W_OK | constants.X_OK) ? moveObstacle(from) : `the folder ${dirname(from)} is read-only`;
  if (obstacle) throw new DiskRefusal(`it would have to be copied to another disk and then removed, and ${obstacle}`);
  copyTree(from, to);
  try {
    rmSync(from, { recursive: true });
  } catch (err) {
    throw new DiskRefusal(`a complete copy is now at ${to}, but the original could not be removed completely (${(err as Error).message}); what is left of it is still at ${from}`);
  }
}

export type Trash = ReturnType<typeof createTrash>;

/**
 * "Delete" in TDZ means: moved to <dataDir>/trash/<timestamp>/<its absolute path>. Nothing of the
 * person's is ever removed for good; they can look there, and empty it when they like.
 */
export function createTrash(dataDir: string) {
  const root = join(dataDir, "trash");
  return {
    root,
    /** Moves the file, folder or link at `path` (not what a link points to) into the trash. Returns where it went. */
    put(path: string): string {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19); // 2026-12-01T08-51-12
      const inside = path.split(sep).filter(Boolean);
      let target = join(root, stamp, ...inside);
      // The same path deleted twice within a second: a second folder rather than a refusal.
      while (lstatOrNull(target)) target = join(root, `${stamp}-${randomId(4)}`, ...inside);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      moveAnywhere(path, target);
      return target;
    },
  };
}

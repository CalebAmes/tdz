// Reading the CLIs' own configuration files (claude, codex, opencode) — which TDZ only ever reads.
//
// These files belong to the person and some hold credentials, so reading is careful in one place:
// only regular files, only up to a size, and a symbolic link is followed only when it stays inside
// the folders the caller trusts (the home directory; for a project file also its own folder).
import { closeSync, constants as fsConstants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

/** Larger files are not read at all: a real config is a few KB… */
export const CONFIG_MAX_BYTES = 256 * 1024;
/** …except ~/.claude.json, which claude also keeps its history in and which can reach a few MB. */
export const CLAUDE_JSON_MAX_BYTES = 5 * 1024 * 1024;

export type ConfigText =
  | { kind: "text"; text: string }
  | { kind: "missing" }
  /** There is something at that path, but it was not read; `reason` is fit to show. */
  | { kind: "skipped"; reason: string };

const isInside = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * The text of a configuration file. `within`: the folders its real location may be in (links
 * leading anywhere else are not followed). Never throws, and never blocks on something that is not
 * a regular file (a FIFO someone left there would otherwise hang the server).
 */
export function readConfigText(path: string, within: readonly string[], maxBytes = CONFIG_MAX_BYTES): ConfigText {
  const real = realOrNull(path);
  if (real === null) return { kind: "missing" }; // also a link that leads nowhere
  const roots = within.map(realOrNull).filter((root): root is string => root !== null);
  if (!roots.some((root) => isInside(real, root))) return { kind: "skipped", reason: "is a link that leads outside the home directory" };
  let fd: number;
  try {
    // O_NONBLOCK: opening a FIFO for reading must not wait for a writer.
    fd = openSync(real, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  } catch (err) {
    return { kind: "skipped", reason: `cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"})` };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { kind: "skipped", reason: "is not a regular file" };
    if (stat.size > maxBytes) return { kind: "skipped", reason: `is larger than ${maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${Math.round(maxBytes / 1024)} KB`}` };
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read);
      if (count === 0) break;
      read += count;
    }
    return { kind: "text", text: buffer.subarray(0, read).toString("utf8") };
  } catch (err) {
    return { kind: "skipped", reason: `cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"})` };
  } finally {
    closeSync(fd);
  }
}

/** codex's user configuration: $CODEX_HOME/config.toml, normally ~/.codex/config.toml. */
export function codexConfigFile(home: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CODEX_HOME || join(home, ".codex"), "config.toml");
}

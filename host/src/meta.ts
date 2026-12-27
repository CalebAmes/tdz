// Reading meta.json (what to run) and checking it can be run at all.

import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { readJsonObject } from "./files.ts";
import { META_FILE } from "./protocol.ts";
import type { HostMeta } from "./protocol.ts";

const isString = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

/** The session's meta.json, or an Error saying what is wrong with it. */
export function readMeta(sessionDir: string): HostMeta | Error {
  const path = join(sessionDir, META_FILE);
  const raw = readJsonObject(path);
  if (!raw) return new Error(`cannot read ${path}`);
  const { id, file, args, cwd, env, cols, rows, socketPath, chrome } = raw;
  const envOk =
    typeof env === "object" && env !== null && !Array.isArray(env) && Object.values(env).every(isString);
  if (
    !isString(id) || !isString(file) || file === "" || !Array.isArray(args) || !args.every(isString) ||
    !isString(cwd) || !envOk || !isCount(cols) || !isCount(rows) || !isString(socketPath) || !isAbsolute(socketPath)
  ) {
    return new Error(`${path} is not a valid HostMeta`);
  }
  const meta: HostMeta = { id, file, args, cwd, env: env as Record<string, string>, cols, rows, socketPath };
  const wrapperRows = chromeOf(chrome);
  return wrapperRows ? { ...meta, chrome: wrapperRows } : meta;
}

/** The optional "chrome" of a meta.json: two small row counts, or nothing at all when it is anything else. */
function chromeOf(value: unknown): HostMeta["chrome"] {
  if (typeof value !== "object" || value === null) return undefined;
  const { top, bottom } = value as Record<string, unknown>;
  const isRows = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 50;
  return isRows(top) && isRows(bottom) ? { top, bottom } : undefined;
}

/**
 * Why the command cannot be started, or null if it looks startable. Checked up front because the
 * pty only finds out inside the forked child, where all it can do is print and exit with code 1 —
 * which would look like a program that ran and failed.
 */
export function commandProblem(meta: HostMeta): string | null {
  try {
    if (!statSync(meta.cwd).isDirectory()) return `working directory is not a directory: ${meta.cwd}`;
  } catch {
    return `working directory does not exist: ${meta.cwd}`;
  }
  if (meta.file.includes("/")) {
    return isExecutableFile(resolve(meta.cwd, meta.file)) ? null : `not an executable file: ${meta.file}`;
  }
  // Same lookup the child will do: the PATH of the command's own environment.
  const searchPath = meta.env["PATH"] ?? "/usr/bin:/bin";
  const found = searchPath.split(delimiter).some((dir) => dir !== "" && isExecutableFile(join(dir, meta.file)));
  return found ? null : `command not found on PATH: ${meta.file}`;
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

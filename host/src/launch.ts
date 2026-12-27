// Starting a session host as a detached process.

import { spawn } from "node:child_process";
import { closeSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectHost } from "./connection.ts";
import { openForAppend, readRegularFile, writePrivateFile } from "./files.ts";
import { HOST_LOG_FILE, META_FILE } from "./protocol.ts";
import type { HostMeta, HostState } from "./protocol.ts";
import { readState } from "./session-dir.ts";
import { hostEnv } from "./user-umask.ts";

const HOST_MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
const DEFAULT_LAUNCH_TIMEOUT_MS = 10_000;
const RETRY_MS = 25;
const LOG_TAIL_BYTES = 2000;

/** The host could not be launched, or it could not start the command. */
export class LaunchError extends Error {
  /** The state the host wrote before giving up (status "exited", error set), when it got that far. */
  readonly state: HostState | null;

  constructor(message: string, state: HostState | null = null) {
    super(message);
    this.name = "LaunchError";
    this.state = state;
  }
}

/**
 * Writes meta.json into `sessionDir` (creating it) and starts a host for it. The host is its own
 * session leader with no tie to our stdio, so it outlives this process however this process dies.
 *
 * Resolves with the host's state once its socket answers — or, when the command ran and finished
 * before that (think "true"), with the exited state it left in state.json. Rejects with a
 * LaunchError when the command could not be started (`state.error` says why), when the host died,
 * or when it did not come up in time (it is then told to stop).
 */
export async function launchHost(
  sessionDir: string,
  meta: HostMeta,
  opts: { timeoutMs?: number; /** The umask the command is to run with (see user-umask.ts); absent: the host's own. */ userUmask?: number } = {},
): Promise<HostState> {
  const dir = resolve(sessionDir);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The directory may have been a session's for a while (a new host for a session that goes on): the
  // session's own command can have put anything in it. Neither file is opened if something other
  // than a plain file is under its name — opening a pipe left there would make the launcher wait.
  // The environment in meta.json may hold secrets.
  writePrivateFile(join(dir, META_FILE), JSON.stringify(meta, null, 2) + "\n");

  const logPath = join(dir, HOST_LOG_FILE);
  const logFd = openForAppend(logPath);
  let exited = false;
  let spawnError: Error | null = null;
  let hostPid: number | undefined;
  try {
    const child = spawn(process.execPath, [HOST_MAIN, dir], {
      cwd: dir,
      env: hostEnv(process.env, opts.userUmask),
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    hostPid = child.pid;
    child.once("error", (err) => {
      spawnError = err;
      exited = true;
    });
    child.once("exit", () => {
      exited = true;
    });
    child.unref();
  } finally {
    closeSync(logFd);
  }

  const logTail = (): string => {
    const text = (readRegularFile(logPath) ?? "").trim();
    return text ? `; host.log ends: ${text.slice(-LOG_TAIL_BYTES)}` : "";
  };
  /** What the host we started wrote about itself (not a state left by an earlier host in this dir). */
  const ownState = (): HostState | null => {
    const state = readState(dir);
    return state && state.hostPid === hostPid ? state : null;
  };

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (spawnError) throw new LaunchError(`cannot start the session host: ${(spawnError as Error).message}`);
    if (exited) {
      const state = ownState();
      if (state?.error) throw new LaunchError(state.error, state);
      if (state?.status === "exited") return state;
      throw new LaunchError(`the session host exited before it was ready${logTail()}`, state);
    }
    try {
      const connection = await connectHost(meta.socketPath, { timeoutMs: Math.max(RETRY_MS, deadline - Date.now()) });
      const state = connection.state;
      connection.close();
      // Guards against a stale socket of another host answering for ours.
      if (state.hostPid === hostPid) return state;
    } catch {
      // not listening yet
    }
    if (Date.now() >= deadline) {
      if (hostPid !== undefined) {
        try {
          process.kill(hostPid, "SIGTERM");
        } catch {
          // already gone
        }
      }
      throw new LaunchError(`the session host was not ready within ${timeoutMs} ms${logTail()}`, ownState());
    }
    await new Promise((done) => setTimeout(done, RETRY_MS));
  }
}

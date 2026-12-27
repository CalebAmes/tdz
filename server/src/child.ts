// Running a short-lived helper program (git, tmux, ps, the login shell) and reading what it prints.
//
// The server is one thread: a helper that hangs must never hang a request, let alone the server.
// So every run has a deadline, after which the helper and whatever it started are killed, and a
// cap on how much output is kept. Nothing goes through a shell — arguments reach the program exactly as given.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

export type RunOptions = {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** Output beyond this many bytes (per stream) is dropped and the result marked `truncated`. */
  maxBytes?: number;
};

export type RunResult = {
  /** The exit code; null when the program did not end by itself (killed, or never started). */
  code: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  /** Why there is no trustworthy result, worded to follow the program's name: "was not found", "could not be started: …",
   *  "timed out after 5 s". Null when it ran to its end. */
  problem: string | null;
};

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
/** After the program has ended, whatever it left running gets this long to let go of its output before we stop listening. */
const PIPE_GRACE_MS = 200;

/** Runs `file` with `args`. Never rejects and never takes much longer than `timeoutMs`. */
export function run(file: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const chunks = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    const sizes = { stdout: 0, stderr: 0 };
    let truncated = false;
    let problem: string | null = null;
    let done = false;
    let grace: NodeJS.Timeout | null = null;

    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      if (grace) clearTimeout(grace);
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      resolve({ code: problem === null ? code : null, stdout: Buffer.concat(chunks.stdout).toString("utf8"), stderr: Buffer.concat(chunks.stderr).toString("utf8"), truncated, problem });
    };

    let child: ChildProcess | null = null;
    const deadline = setTimeout(() => {
      problem = `timed out after ${Math.round(options.timeoutMs / 100) / 10} s`;
      killGroup(child);
      finish(null);
    }, options.timeoutMs);

    try {
      // Its own process group, so that a deadline can end everything it started, not just itself.
      child = spawn(file, [...args], { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    } catch (err) {
      problem = `could not be started: ${(err as Error).message}`;
      return finish(null);
    }
    const collect = (name: "stdout" | "stderr") => (chunk: Buffer) => {
      const room = maxBytes - sizes[name];
      if (chunk.length > room) truncated = true;
      if (room <= 0) return;
      chunks[name].push(chunk.subarray(0, room));
      sizes[name] += Math.min(chunk.length, room);
    };
    child.stdout?.on("data", collect("stdout"));
    child.stderr?.on("data", collect("stderr"));
    child.on("error", (err) => {
      problem = (err as NodeJS.ErrnoException).code === "ENOENT" ? "was not found" : `could not be started: ${err.message}`;
      finish(null);
    });
    // "close" = ended and all output read. Something the program left running may hold the pipes
    // open forever, so after "exit" the wait for "close" is a short one.
    child.on("close", (code) => finish(code));
    child.on("exit", (code) => {
      grace = setTimeout(() => finish(code), PIPE_GRACE_MS);
    });
  });
}

function killGroup(child: ChildProcess | null): void {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL"); // the group is gone or was never made; the process itself may still be there
  }
}

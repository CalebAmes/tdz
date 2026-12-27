// Finding tmux. It is looked for the way sessions find their commands — through the person's
// login shell, because a server started by launchd has a PATH without Homebrew in it — unless the
// configuration says where it is.
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { userInfo } from "node:os";
import { run } from "../child.ts";
import { readSmallFile } from "../small-file.ts";

/** A login shell gets this long to print where tmux is; profile files can be slow, but not this slow. */
const SHELL_TIMEOUT_MS = 5000;
const VERSION_TIMEOUT_MS = 2000;
/** A tmux configuration larger than this is not read (a real one is a few KB). */
const CONFIG_MAX_BYTES = 256 * 1024;
/** Where package managers put it, for when the login shell cannot be asked (no SHELL, a profile that fails without a terminal). */
const USUAL_PLACES = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin", "/bin"];

export type Located =
  | {
      path: string;
      version: string | null;
      /** Does this tmux take "-T <features>" (tmux 3.2 and later)? Asked of the program itself rather than read off its version. */
      features: boolean;
    }
  | { path: null; reason: string };

export type LocateOptions = {
  /** "tmuxPath" in tdz.config.json / TDZ_TMUX: use this one and look no further. */
  configured: string | null;
  /** The environment sessions inherit (its SHELL and PATH are used). */
  env: NodeJS.ProcessEnv;
  accountShell?: string | null;
  usualPlaces?: readonly string[];
};

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Asks the login shell. "command -v" answers with a path for a program — but with the alias text
 * or a bare name for an alias or a function called tmux, so zsh's and bash's "the program, whatever
 * else has that name" are asked too. Whatever else the profile files print is ignored: only a line
 * that is the absolute path of an executable file counts.
 */
async function askLoginShell(shell: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const script = "command -v tmux 2>/dev/null; whence -p tmux 2>/dev/null; type -P tmux 2>/dev/null; true";
  const result = await run(shell, ["-l", "-i", "-c", script], { env, timeoutMs: SHELL_TIMEOUT_MS, maxBytes: 64 * 1024 });
  return result.stdout.split("\n").map((line) => line.trim()).find((line) => isAbsolute(line) && isExecutableFile(line)) ?? null;
}

/** "tmux 3.5a" → "3.5a"; anything else tmux chooses to print is shown as it is. */
async function versionOf(path: string, env: NodeJS.ProcessEnv): Promise<{ version: string | null } | { reason: string }> {
  const result = await run(path, ["-V"], { env, timeoutMs: VERSION_TIMEOUT_MS, maxBytes: 4096 });
  if (result.problem !== null) return { reason: `${path} ${result.problem}` };
  if (result.code !== 0) return { reason: `${path} -V failed (code ${result.code}); is it really tmux?` };
  const text = result.stdout.trim().split("\n")[0]?.replace(/^tmux\s+/, "").slice(0, 60) ?? "";
  return { version: text === "" ? null : text };
}

export async function locateTmux(options: LocateOptions): Promise<Located> {
  const { env } = options;
  let path: string | null;
  if (options.configured !== null) {
    if (!isAbsolute(options.configured) || !isExecutableFile(options.configured)) return { path: null, reason: `tmuxPath is set to ${options.configured}, which is not an executable file` };
    path = options.configured;
  } else {
    const shell = env.SHELL || (options.accountShell === undefined ? userInfo().shell : options.accountShell);
    path = shell ? await askLoginShell(shell, env) : null;
    path ??= [...(env.PATH ?? "").split(delimiter).filter(isAbsolute), ...(options.usualPlaces ?? USUAL_PLACES)].map((dir) => join(dir, "tmux")).find(isExecutableFile) ?? null;
    if (path === null) return { path: null, reason: 'tmux was not found (asked your login shell and looked in the usual places); install it, or set "tmuxPath" in tdz.config.json' };
  }
  const version = await versionOf(path, env);
  if ("reason" in version) return { path: null, reason: version.reason };
  // An option tmux does not know ends it with a usage message before it gets to -V.
  const features = (await run(path, ["-T", "RGB", "-V"], { env, timeoutMs: VERSION_TIMEOUT_MS, maxBytes: 4096 })).code === 0;
  return { path, version: version.version, features };
}

/**
 * What a tmux server started now would have a global option set to, read from the person's tmux
 * configuration — for when no server is running that could be asked. A value the configuration
 * sets itself ("set -g prefix C-a"); `builtin` (tmux's own default) when there is no configuration
 * or one that plainly does not touch the option; null when the configuration could set it in ways
 * this does not follow (other files sourced, scripts run).
 */
export function optionFromConfig(home: string, env: NodeJS.ProcessEnv, option: string, builtin: string): string | null {
  const candidates = [join(home, ".tmux.conf"), join(env.XDG_CONFIG_HOME || join(home, ".config"), "tmux", "tmux.conf")];
  // (read as a small regular file: whatever else is at that path — a pipe, something huge — is as good as no configuration we can read)
  const text = candidates.map((path) => readSmallFile(path, CONFIG_MAX_BYTES)).find((found) => found !== null) ?? null; // tmux reads the first of these that exists
  if (text === null) return candidates.some((path) => existsSync(path)) ? null : builtin;
  // set / set-option, with -g among its flags:  set -g prefix C-a
  const line = new RegExp(`^[ \\t]*set(?:-option)?((?:[ \\t]+-[A-Za-z]+)+)[ \\t]+${option}[ \\t]+["']?([^\\s"'#]+)`, "gm");
  const set = [...text.matchAll(line)].filter((match) => match[1]!.includes("g")).at(-1);
  if (set) return set[2]!;
  return /^[ \t]*(source(-file)?|run(-shell)?|if(-shell)?)\b/m.test(text) ? null : builtin;
}

/** The prefix key a tmux server started now would have; null when the configuration does not let us tell. */
export const prefixFromConfig = (home: string, env: NodeJS.ProcessEnv) => optionFromConfig(home, env, "prefix", "C-b");

// Making an MCP server's command line or URL safe to show.
//
// The CLIs' configuration files hold credentials in every shape: after "--api-key" and after "-p",
// glued to a flag, inside a connection string, in JSON, as "user:password@host", as a URL's path.
// So nothing is shown because it does not look like a secret — the rule is the other way round:
// an argument is shown only when it is clearly harmless, and everything else is masked.
//
// What is shown of a command line:
//   - the program, and the names of flags (never what follows "=" unless that is harmless itself);
//   - after a package runner (npx, uvx, docker run, python -m, …): the package or script it runs;
//   - plain paths and file names, scoped package names (@scope/name), a few plain words (stdio, run,
//     mcp, …), small numbers;
//   - of a URL: scheme, host, port, and the path segments that are everyday endpoint words (mcp, sse, v1, api, …);
//   - of NAME=value: the name.
// A value that follows a flag whose name speaks of a credential is masked whatever it looks like.
import { cleanName } from "../names.ts";

export const MASK = "••••";
const SUMMARY_MAX = 300;

/** A name (of a flag or a variable) that says its value is a credential. */
const SECRET_NAME = /token|secret|key|pass|pw|credential|auth|bearer|cookie|header|user|login|dsn|conn|cert|sig|pin|otp|session|jwt|salt/i;

const KNOWN_TOKEN_PREFIX = /^(sk-|pk-|rk-|ghp_|gho_|ghu_|ghs_|github_pat_|glpat-|xox[abposr]-|AKIA|ASIA|AIza|ya29\.|eyJ)/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for text that reads like a generated credential. A veto on everything that would otherwise be shown. */
export function looksSecret(text: string): boolean {
  if (KNOWN_TOKEN_PREFIX.test(text) || UUID.test(text)) return true;
  // A long unbroken run of letters and digits mixed (or of hex): keys, hashes, JWT parts.
  return (text.match(/[A-Za-z0-9+=]+/g) ?? []).some((run) => (run.length >= 20 && /[0-9]/.test(run) && /[A-Za-z]/.test(run)) || (run.length >= 32 && /^[0-9a-f]+$/i.test(run)));
}

/** Programs that run another program or package: what they run is worth showing. */
const RUNNERS = new Set(["npx", "bunx", "pnpm", "yarn", "npm", "uvx", "uv", "pipx", "python", "python3", "node", "deno", "bun", "tsx", "docker", "podman", "env", "java", "ruby", "php", "dotnet", "cargo", "go"]);
/** Flags of those runners that take no value (or take the thing that is run): they do not hide what follows. */
const RUNNER_FLAGS = new Set(["-y", "--yes", "-q", "--quiet", "-i", "-t", "-it", "-ti", "--rm", "--interactive", "-m", "-jar", "--", "--stdio"]);
/** Words that say how a server is run, never what with. */
const PLAIN_WORDS = new Set(["mcp", "server", "stdio", "sse", "http", "https", "run", "start", "serve", "dlx", "exec", "tool", "true", "false", "production", "development", "latest"]);
/** Single-dash flags that are words (everything else with one dash is a letter, perhaps with its value glued on). */
const WORD_FLAGS = new Set(["-jar", "-cp", "-classpath", "-it", "-ti", "-rm", "-stdio", "-yes", "-version", "-help"]);

const LONG_FLAG = /^--[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
const SCOPED_PACKAGE = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const VERSIONED_PACKAGE = /^[a-z0-9][a-z0-9._-]*@(\d[A-Za-z0-9.+-]*|latest|next|beta|alpha|canary|rc|stable|nightly)$/;
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const FILE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}\.(py|js|mjs|cjs|ts|sh|jar|rb|php|pl|json|toml|ya?ml|db|sqlite|txt|md)$/;
/** NAME=value where NAME is written the way variables and options are. */
const ASSIGNMENT = /^([A-Z][A-Z0-9_]{0,63}|[a-z][a-z0-9_.-]{0,39})=([\s\S]+)$/;
const isUrl = (text: string) => /^[a-z][a-z0-9+.-]*:\/\/\S/i.test(text);

/** A path as people write them: no credentials can hide in it ("@", ":", "=", quotes and the like are not path characters here). */
function isPlainPath(text: string): boolean {
  if (text === "." || text === "..") return true;
  if (text.length > 200 || looksSecret(text)) return false;
  if (/^(~|\.{1,2})?\/[A-Za-z0-9._~/-]*$/.test(text)) return true;
  // With spaces only as folder names have them — "/Users/me/Library/Application Support/x": a capitalised word after
  // each space. ("/opt/tool hunter2" and "/opt/tool --token abc" are command lines, not paths.)
  if (/^(~|\.{1,2})?\/[A-Za-z0-9._~/-]+( [A-Z][A-Za-z]*(\/[A-Za-z0-9._~/-]*)?)+$/.test(text)) return true;
  return /^[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)+\/?$/.test(text); // relative, or an image like ghcr.io/owner/name
}

/** An argument that is harmless wherever it stands. */
function isHarmless(text: string): boolean {
  if (PLAIN_WORDS.has(text) || /^\d{1,5}$/.test(text)) return true;
  if (looksSecret(text)) return false;
  return SCOPED_PACKAGE.test(text) || FILE_NAME.test(text) || isPlainPath(text);
}

/** "ghcr.io/owner/image:tag" → the image with its tag masked; null for anything that is not a path with a ":suffix". */
function pathWithSuffix(text: string): string | null {
  const parts = /^([A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)+):[^/@\s]+$/.exec(text);
  return parts && isPlainPath(parts[1]!) ? `${parts[1]}:${MASK}` : null;
}

/** The words MCP endpoints are made of. A URL path segment that is none of them (or a one- or two-digit number) may be a key. */
const PATH_WORDS = new Set([
  "mcp", "sse", "api", "v1", "v2", "v3", "v4", "server", "servers", "stream", "streamable", "http", "message", "messages", "rpc", "jsonrpc",
  "events", "connect", "public", "latest", "stable", "beta", "default", "main", "s", "u", "app", "apps", "services", "service", "tools",
]);
const isPlainSegment = (segment: string) => segment === "" || PATH_WORDS.has(segment) || /^\d{1,2}$/.test(segment);

/**
 * A URL as it may be shown: scheme, host and port, and a path in which every segment that is not a
 * plain word is masked. Credentials ("user:password@"), the query string and the fragment are dropped.
 */
export function safeUrl(text: string): string {
  // Taken apart by hand: the URL parser refuses "${VAR}" in a host, and rewrites what it accepts.
  const parts = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i.exec(text);
  if (!parts) return MASK;
  const [, scheme, authority, path] = parts as unknown as [string, string, string, string];
  const host = authority.slice(authority.lastIndexOf("@") + 1);
  const shownHost = /^[A-Za-z0-9.${}_:[\]-]+$/.test(host) && !looksSecret(host) ? host : MASK;
  const shownPath = path.split("/").map((segment) => (isPlainSegment(segment) ? segment : MASK)).join("/");
  return `${scheme.toLowerCase()}://${shownHost}${shownPath}`;
}

/** The value of NAME=value or --name=value: itself when harmless and the name does not speak of a credential. */
function shownValue(name: string, value: string): string {
  if (SECRET_NAME.test(name)) return MASK;
  if (isUrl(value)) return safeUrl(value);
  return isHarmless(value) ? value : MASK;
}

/**
 * A command line with everything masked that is not clearly harmless. `words`: the program, then
 * its arguments. The result has as many words as went in.
 */
export function safeCommand(words: readonly string[]): string[] {
  const [program, ...args] = words;
  if (program === undefined) return [];
  const shownProgram = (PLAIN_NAME.test(program) || isPlainPath(program)) && !looksSecret(program) ? program : MASK;
  const out = [shownProgram];
  // "Runs something": the next plain word is the package or script, and is shown.
  let running = RUNNERS.has(program.split("/").pop() ?? "");
  // The previous word was a flag whose name speaks of a credential: whatever comes now is its value.
  let credentialNext = false;
  for (const arg of args) {
    const isFlag = arg.startsWith("-") && arg.length > 1;
    const afterCredentialFlag = credentialNext && !isFlag;
    credentialNext = false;
    if (afterCredentialFlag) {
      out.push(MASK);
      running = false;
    } else if (isFlag) {
      const equals = arg.indexOf("=");
      const name = equals === -1 ? arg : arg.slice(0, equals);
      if (equals !== -1 && LONG_FLAG.test(name)) out.push(`${name}=${shownValue(name, arg.slice(equals + 1))}`);
      else if (arg === "--" || LONG_FLAG.test(arg) || /^-[A-Za-z]$/.test(arg) || WORD_FLAGS.has(arg)) out.push(arg);
      else if (/^-[A-Za-z]/.test(arg)) out.push(arg.slice(0, 2) + MASK); // "-pSECRET": the letter, not what is glued to it
      else out.push(MASK);
      credentialNext = equals === -1 && SECRET_NAME.test(arg.length === 2 ? SHORT_CREDENTIAL_FLAGS[arg] ?? "" : arg);
      running = running && RUNNER_FLAGS.has(arg);
    } else {
      const assignment = ASSIGNMENT.exec(arg);
      if (assignment) out.push(`${assignment[1]}=${shownValue(assignment[1]!, assignment[2]!)}`); // "env KEY=… npx …": still running something
      else if (isUrl(arg)) out.push(safeUrl(arg));
      else if (isHarmless(arg)) out.push(arg);
      else if (running && (PLAIN_NAME.test(arg) || VERSIONED_PACKAGE.test(arg)) && !looksSecret(arg)) {
        out.push(arg);
        running = RUNNERS.has(arg); // "env npx pkg", "uv run …": what it runs is itself a runner
        continue;
      } else out.push(pathWithSuffix(arg) ?? MASK);
      running = running && (assignment !== null || PLAIN_WORDS.has(arg));
    }
  }
  return out;
}

/** What the usual one-letter flags stand for, where that is a credential. */
const SHORT_CREDENTIAL_FLAGS: Record<string, string> = { "-p": "password", "-u": "user", "-k": "key", "-H": "header", "-t": "token", "-a": "auth", "-s": "secret", "-P": "password", "-U": "user" };

/** A command line for display: words separated by spaces, quoted where they contain one; cut to a sensible length. */
export function commandLine(words: readonly string[]): string {
  const line = words.map((word) => (word === "" || /\s/.test(word) ? JSON.stringify(word) : word)).join(" ");
  return cut(line, SUMMARY_MAX);
}

/** Text for display: one line, no control or invisible characters (a name must not look like another), at most `max` characters. */
export function cut(text: string, max: number): string {
  const line = cleanName(text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " "));
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

/** The name of a variable or header as it may be shown: itself, unless it reads like a credential put in the wrong place. */
export function safeName(name: string, max: number): string {
  const shown = cut(name, max);
  return looksSecret(shown) ? MASK : shown;
}

// Where TDZ's settings come from: defaults, then tdz.config.json at the repo root, then TDZ_* env vars.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Config = {
  /** Address to listen on. 127.0.0.1 by default; put a VPN address or 0.0.0.0 here to listen beyond this machine. */
  host: string;
  port: number;
  /** Extra names this server may be reached by (e.g. "mybox.tailnet-name.ts.net"). See guard.ts. */
  allowedHosts: string[];
  /** Repo root: everything TDZ owns lives under it. */
  root: string;
  /** Runtime state (database, session directories). Git-ignored. Override with TDZ_DATA_DIR or "dataDir". */
  dataDir: string;
  /** Agent roots and knowledge bases may also lie outside the home directory, e.g. on an external disk (TDZ_ALLOW_OUTSIDE_HOME=1 / "allowOutsideHome"). */
  allowOutsideHome: boolean;
  /** Where an earlier TDZ kept its "zone" (TDZ_ZONE_DIR or "zoneDir"). Only read, to undo the links it made — see legacy-zone.ts. */
  zoneDir: string;
  /** Initial value of the "use fake agents" setting, until it is changed in the app. */
  fakeAgents: boolean;
  /** How many sessions may be running at once (TDZ_MAX_SESSIONS / "maxSessions"). A brake on runaway clients, not a quota. */
  maxSessions: number;
  /** Whom a push service could contact about this server's messages (the VAPID "subject"): a mailto: or https: URL (TDZ_PUSH_CONTACT / "pushContact"). */
  pushContact: string;
  /** Also send push messages to endpoints on private addresses and over plain http (TDZ_PUSH_ALLOW_PRIVATE=1 / "pushAllowPrivate"): a push relay of your own. */
  pushAllowPrivate: boolean;
  /** Where tmux is, when TDZ should not look for it through the login shell (TDZ_TMUX / "tmuxPath"): an absolute path. */
  tmuxPath: string | null;
  /** Folder holding the stand-in claude / codex / opencode scripts. */
  fakeAgentBin: string;
  /** Built frontend. */
  webDist: string;
  version: string;
};

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "..", "..");

function readJson(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    throw new Error("expected a JSON object");
  } catch (err) {
    throw new Error(`Cannot read ${path}: ${(err as Error).message}`);
  }
}

function flag(value: unknown): boolean {
  return value === true || value === "1" || value === "true";
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof value === "string") return value.split(",").map((s) => s.trim()).filter(Boolean);
  return [];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, root: string = repoRoot): Config {
  const file = readJson(join(root, "tdz.config.json"));
  const pkg = readJson(join(root, "package.json"));
  const port = Number(env.TDZ_PORT ?? file.port ?? 3333);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Bad port: ${env.TDZ_PORT ?? file.port}`);
  const maxSessions = Number(env.TDZ_MAX_SESSIONS ?? file.maxSessions ?? 32);
  if (!Number.isInteger(maxSessions) || maxSessions < 1) throw new Error(`Bad maxSessions: ${env.TDZ_MAX_SESSIONS ?? file.maxSessions}`);
  const pushContact = String(env.TDZ_PUSH_CONTACT ?? file.pushContact ?? "mailto:tdz@localhost");
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(pushContact)) throw new Error(`Bad pushContact: ${pushContact} (expected "mailto:you@example.com" or an https URL)`);
  return {
    host: String(env.TDZ_HOST ?? file.host ?? "127.0.0.1"),
    port,
    allowedHosts: [...list(file.allowedHosts), ...list(env.TDZ_ALLOWED_HOSTS)],
    root,
    // A relative dataDir in the config file is relative to the repo, not to wherever the server was started.
    dataDir: resolve(root, String(env.TDZ_DATA_DIR ?? file.dataDir ?? "data")),
    zoneDir: resolve(root, String(env.TDZ_ZONE_DIR ?? file.zoneDir ?? "zone")),
    allowOutsideHome: flag(env.TDZ_ALLOW_OUTSIDE_HOME ?? file.allowOutsideHome),
    fakeAgents: flag(env.TDZ_FAKE_AGENTS ?? file.fakeAgents),
    maxSessions,
    pushContact,
    pushAllowPrivate: flag(env.TDZ_PUSH_ALLOW_PRIVATE ?? file.pushAllowPrivate),
    tmuxPath: String(env.TDZ_TMUX ?? file.tmuxPath ?? "") || null,
    fakeAgentBin: join(root, "fake-agent", "bin"),
    webDist: join(root, "web", "dist"),
    version: typeof pkg.version === "string" ? pkg.version : "0.0.0",
  };
}

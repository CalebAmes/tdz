// Shared by the tests: temp data directories, an in-memory session host, a test server and small clients.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import type { Account, EventsMessage, Session, TermServerMessage, Settings, Usage } from "../../shared/api.ts";
import { isAlive, readState } from "../../host/src/client.ts";
import { loadConfig } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { createGuard } from "../src/guard.ts";
import { startServer } from "../src/server.ts";
import type { RunningServer, ServerOptions } from "../src/server.ts";
import type { HostApi, HostLink, HostMeta, HostState, Snapshot } from "../src/sessions/host.ts";

export function tempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "tdz-test-")));
}

export function testConfig(dataDir: string, env: Record<string, string> = {}): Config {
  // The retired zone folder is looked for inside the temp data directory: a test never sees the real <repo>/zone.
  // Nor the person's tmux, in which sessions would start by default: a test that wants one names it.
  return loadConfig({ TDZ_DATA_DIR: dataDir, TDZ_ZONE_DIR: join(dataDir, "zone"), TDZ_TMUX: join(dataDir, "no-tmux"), TDZ_PORT: "0", TDZ_HOST: "127.0.0.1", ...env });
}

export const testGuard = () => createGuard(["127.0.0.1", "localhost"]);

/**
 * The processor time this process spent while `work` ran, in milliseconds — for claims about how
 * much work something is. Unlike time on the clock it does not grow because other programs (or
 * the other test files, which run at the same moment) keep the machine busy.
 */
export async function cpuMs(work: () => unknown): Promise<number> {
  const before = process.cpuUsage();
  await work();
  const spent = process.cpuUsage(before);
  return (spent.user + spent.system) / 1000;
}

/** Polls until `probe` returns something truthy. */
export async function until<T>(probe: () => T | Promise<T>, what: string, timeoutMs = 10_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await delay(20);
  }
}

// ---- an in-memory session host -------------------------------------------------------------------

export type FakeSession = {
  meta: HostMeta;
  state: HostState;
  screen: string;
  input: string;
  links: Set<{ output(chunk: Buffer): void; state(): void; drop(): void }>;
  /** The command prints something. */
  print(text: string): void;
  /** The command sets the terminal's title, as the host reports it (see steadyTitle in shared/titles.ts). */
  title(steady: string): void;
  /** The command ends; the host reports it and goes away. */
  exit(exitCode: number | null, signal?: string | null): void;
  /** The host dies without a word. */
  vanish(): void;
};

export type FakeHosts = {
  api: HostApi;
  sessions: Map<string, FakeSession>;
  launchError: Error | null;
  /** Make connecting slow, like a real host socket right after a server restart. */
  connectDelayMs: number;
};

export function createFakeHosts(): FakeHosts {
  const sessions = new Map<string, FakeSession>(); // by session directory
  const alive = new Set<number>();
  let nextPid = 100_000;
  const bySocket = (path: string) => [...sessions.values()].find((s) => s.meta.socketPath === path);

  const hosts: FakeHosts = {
    sessions,
    launchError: null,
    connectDelayMs: 0,
    api: {
      async launch(sessionDir, meta) {
        if (hosts.launchError) throw hosts.launchError;
        const hostPid = nextPid++;
        alive.add(hostPid);
        const session: FakeSession = {
          meta,
          screen: "",
          input: "",
          links: new Set(),
          state: {
            id: meta.id, hostPid, childPid: nextPid++, status: "running", exitCode: null, signal: null, error: null,
            startedAt: new Date().toISOString(), exitedAt: null, lastOutputAt: null, lastLine: "", cols: meta.cols, rows: meta.rows,
          },
          print(text) {
            session.screen += text;
            session.state = { ...session.state, lastOutputAt: new Date().toISOString(), lastLine: text.trim().split("\n").at(-1) ?? "" };
            for (const link of [...session.links]) link.output(Buffer.from(text));
            for (const link of [...session.links]) link.state();
          },
          title(steady) {
            session.state = { ...session.state, title: steady };
            for (const link of [...session.links]) link.state();
          },
          exit(exitCode, signal = null) {
            session.state = { ...session.state, status: "exited", exitCode, signal, exitedAt: new Date().toISOString() };
            alive.delete(hostPid);
            for (const link of [...session.links]) link.state();
            for (const link of [...session.links]) link.drop();
          },
          vanish() {
            alive.delete(hostPid);
            for (const link of [...session.links]) link.drop();
          },
        };
        sessions.set(sessionDir, session);
        return session.state;
      },
      async connect(socketPath) {
        if (hosts.connectDelayMs) await delay(hosts.connectDelayMs);
        const session = bySocket(socketPath);
        if (!session || !alive.has(session.state.hostPid)) throw new Error("ECONNREFUSED");
        const onOutput = new Set<(chunk: Buffer) => void>();
        const onState = new Set<(state: HostState) => void>();
        const onClose = new Set<() => void>();
        let state = session.state;
        let open = true;
        const end = {
          output: (chunk: Buffer) => onOutput.forEach((cb) => cb(chunk)),
          state: () => {
            state = session.state;
            onState.forEach((cb) => cb(state));
          },
          drop: () => {
            if (!open) return;
            open = false;
            session.links.delete(end);
            onClose.forEach((cb) => cb());
          },
        };
        session.links.add(end);
        const subscribe = <T>(set: Set<T>, cb: T) => {
          set.add(cb);
          return () => set.delete(cb);
        };
        const link: HostLink = {
          get state() {
            return state;
          },
          input(data) {
            if (open) session.input += data.toString();
          },
          resize(cols, rows) {
            if (!open || (session.state.cols === cols && session.state.rows === rows)) return;
            session.state = { ...session.state, cols, rows };
            for (const other of [...session.links]) other.state();
          },
          snapshot(cb) {
            // Like the real host: answered later, at a definite place between output chunks.
            setImmediate(() => {
              if (open) cb({ cols: session.state.cols, rows: session.state.rows, data: session.screen });
            });
          },
          stop(mode) {
            if (open && session.state.status === "running") session.exit(null, mode === "now" ? "SIGKILL" : "SIGHUP");
          },
          onOutput: (cb) => subscribe(onOutput, cb),
          onState: (cb) => subscribe(onState, cb),
          onClose: (cb) => subscribe(onClose, cb),
          close() {
            open = false;
            session.links.delete(end);
          },
        };
        return link;
      },
      readState: (sessionDir) => sessions.get(sessionDir)?.state ?? null,
      readFinalSnapshot(sessionDir): Snapshot | null {
        const session = sessions.get(sessionDir);
        return session?.state.status === "exited" ? { cols: session.state.cols, rows: session.state.rows, data: session.screen } : null;
      },
      isAlive: (pid) => alive.has(pid),
      socketPath: (sessionDir) => join(sessionDir, "host.sock"),
    },
  };
  return hosts;
}

// ---- a server under test ---------------------------------------------------------------------------

export type TestServer = RunningServer & {
  dataDir: string;
  /** A temp folder that stands for "~" (the CLIs' user-level folders, agent roots); never the real home. */
  home: string;
  origin: string;
  /** A JSON API call. */
  api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
  /** Stops the server, ends every session host it started and removes the data directory. */
  destroy(): Promise<void>;
};

/** Ends the real hosts (and their commands) that live in a data directory. */
export async function killHosts(dataDir: string): Promise<void> {
  const sessionsDir = join(dataDir, "sessions");
  let ids: string[] = [];
  try {
    ids = readdirSync(sessionsDir);
  } catch {
    return;
  }
  const pids: number[] = [];
  for (const id of ids) {
    const state = readState(join(sessionsDir, id));
    if (!state) continue;
    if (state.childPid && isAlive(state.childPid)) {
      try {
        process.kill(-state.childPid, "SIGKILL"); // the command's whole process group
      } catch {
        // already gone
      }
    }
    pids.push(state.hostPid);
  }
  // Hosts end by themselves once their command is gone; insist if one does not.
  const deadline = Date.now() + 3000;
  while (pids.some(isAlive) && Date.now() < deadline) await delay(25);
  for (const pid of pids.filter(isAlive)) process.kill(pid, "SIGKILL");
}

/** Agent listings are not remembered (scanCacheMs 0) unless asked for: tests change folders behind the server's back all the time. */
export async function startTestServer(options: ServerOptions & { dataDir?: string; config?: Record<string, string> } = {}): Promise<TestServer> {
  const dataDir = options.dataDir ?? tempDir();
  // Beside the data directory, not inside it (agent roots may not be there); a server restarted on the same data finds the same home.
  const home = options.home ?? `${dataDir}-home`;
  mkdirSync(home, { recursive: true });
  const env = {
    ...process.env,
    SHELL: "/bin/sh", // the same shell everywhere, whatever the account's is (as a login shell it still reads /etc/profile and ~/.profile)
    FAKE_AGENT_SPEED: "0",
    FAKE_AGENT_HOME: join(dataDir, "fake-agent"),
  };
  // Nobody is asked for usage unless the test says how: with the stand-ins off it would be the person's own CLIs.
  const usage: ServerOptions["usage"] = { read: async () => ({ problem: { kind: "not-found", detail: null } }) };
  const server = await startServer(testConfig(dataDir, { TDZ_FAKE_AGENTS: "1", ...options.config }), testGuard(), { log: () => {}, env, home, scanCacheMs: 0, usage, ...options });
  const origin = `http://127.0.0.1:${server.port}`;
  return {
    ...server,
    dataDir,
    home,
    origin,
    async api(method, path, body) {
      const send = () =>
        fetch(`${origin}/api${path}`, {
          method,
          headers: { "x-tdz": "1", ...(body === undefined ? {} : { "content-type": "application/json" }) },
          body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
        });
      // A kept-alive connection the server closed at the very moment it is reused (a test that waited about as long as the
      // server keeps idle connections) fails without the request having been handled: a read is simply sent again, as a browser would.
      const res = await send().catch((err: unknown) => {
        if (method !== "GET") throw err;
        return send();
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    async destroy() {
      await server.close();
      await killHosts(dataDir);
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      if (options.home === undefined) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

// ---- the person's folders --------------------------------------------------------------------------

const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

/**
 * Builds the layout from docs/agents-in-place.md under `home` and returns the root's path:
 * ~/agents with AGENTS.md (CLAUDE.md linked to it), root skills (.claude/skills linked to them), a
 * knowledge base, the agents neon, ramen and team/sake, the non-agent scratch — and ~/.claude.
 */
export function buildExampleHome(home: string): string {
  const root = join(home, "agents");
  const file = (path: string, content: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  file(join(root, "AGENTS.md"), "# Agents\n\nRoot instructions.\n");
  symlinkSync("AGENTS.md", join(root, "CLAUDE.md"));
  file(join(root, "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Review a change before it is committed\n---\n\n# review\n");
  file(join(root, "skills", "deploy", "SKILL.md"), "---\nname: deploy\ndescription: >\n  Ship the current branch\n  to production\n---\n\n# deploy\n");
  file(join(root, "skills", "deploy", "notes.md"), "Run the checks first.\n");
  mkdirSync(join(root, ".claude"));
  symlinkSync("../skills", join(root, ".claude", "skills"));
  file(join(root, "kb", "index.md"), "---\ntitle: The index\ntags: [start, map]\n---\n\n# Knowledge base\n\nStart here. See [deploying](howto/deploy.md).\n");
  file(join(root, "kb", "howto", "deploy.md"), "# How to deploy\n\nPush the red button. Then wait for the ramen to cool.\n");
  file(join(root, "kb", "report.html"), "<!doctype html><html><head><title>Quarterly report</title></head><body><h1>Report</h1><p>Numbers went <b>up</b> &amp; to the right.</p><script>fetch('/api/health')</script></body></html>\n");
  mkdirSync(join(root, "kb", "img"));
  writeFileSync(join(root, "kb", "img", "diagram.png"), Buffer.from(ONE_PIXEL_PNG, "base64"));
  file(join(root, "neon", "AGENTS.md"), "# neon\n\nThe market agent.\n");
  symlinkSync("AGENTS.md", join(root, "neon", "CLAUDE.md"));
  file(join(root, "neon", "skills", "market", "SKILL.md"), "---\nname: market\ndescription: \"Read the night market prices\"\n---\n");
  file(join(root, "neon", "kb", "notes.md"), "# Notes\n\nPrices rise at midnight.\n");
  file(join(root, "ramen", "AGENTS.md"), "# ramen\n");
  file(join(root, "team", "sake", "CLAUDE.md"), "# sake\n");
  file(join(root, "scratch", "todo.txt"), "just a file\n");
  file(join(home, ".claude", "CLAUDE.md"), "# Global\n");
  file(join(home, ".claude", "skills", "global-helper", "SKILL.md"), "---\nname: global-helper\ndescription: Available everywhere\n---\n");
  return root;
}

/**
 * Builds what the phase-3 TDZ left behind: a zone folder at `zone` and its links in `home` and in a
 * project — in the formats that version wrote (absolute link targets; links.json ledgers with
 * "adopt" and "replace" entries, the latter naming a zone-relative backup; agent.json; cli-paths.json).
 * The layout was taken from a zone made by running that version's own code.
 */
export function buildOldZone(home: string, zone: string): { project: string; stamp: string } {
  const project = join(home, "projects", "neon-market");
  const stamp = "2026-12-01T08-51-12";
  const file = (path: string, content: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const link = (target: string, at: string) => {
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(target, at);
  };
  const backupOf = (path: string) => `.backup/${stamp}${path}`;
  const marker = "<!-- tdz: template, replace me -->";

  // the zone: root instructions adopted from ~/.claude/CLAUDE.md and edited since, a root skill, two agents
  file(join(zone, "AGENTS.md"), "# my own claude instructions\n\nEdited in the zone afterwards.\n");
  file(join(zone, "cli-paths.json"), JSON.stringify({
    claude: { globalInstructions: "~/.claude/CLAUDE.md", globalSkills: "~/.claude/skills", projectInstructions: "CLAUDE.local.md", projectSkills: ".claude/skills" },
    codex: { globalInstructions: "~/.codex/AGENTS.md", globalSkills: "~/.codex/skills", projectInstructions: "AGENTS.md", projectSkills: ".codex/skills" },
    opencode: { globalInstructions: "~/.config/opencode/AGENTS.md", globalSkills: "~/.config/opencode/skill", projectInstructions: "AGENTS.md", projectSkills: ".opencode/skill" },
  }, null, 2) + "\n");
  file(join(zone, "skills", "review", "SKILL.md"), "---\nname: review\n---\nzone review\n");
  mkdirSync(join(zone, "kb"), { recursive: true });
  file(join(zone, "agents", "neon", "AGENTS.md"), "# neon, written in the zone\n");
  file(join(zone, "agents", "neon", "agent.json"), JSON.stringify({ name: "neon", kind: "claude", project, profileId: "claude", command: null, note: "", color: "#ff3b5c", createdAt: "2026-12-01T08:00:00.000Z" }, null, 2) + "\n");
  file(join(zone, "agents", "neon", "skills", "deploy", "SKILL.md"), "project deploy, adopted\n");
  file(join(zone, "agents", "idle", "AGENTS.md"), `# idle\n\nNever edited.\n\n${marker}\n`);
  file(join(zone, "agents", "idle", "agent.json"), JSON.stringify({ name: "idle", kind: "codex", project: join(home, "projects", "gone"), profileId: null, command: "codex" }) + "\n");
  file(join(zone, ".trash", `${stamp}-AGENTS.md`), `# Instructions for every agent\n\n${marker}\n`);

  // what "replace" moved aside
  file(join(zone, backupOf(join(home, ".claude", "skills", "review", "SKILL.md"))), "their review skill\n");
  file(join(zone, backupOf(join(project, "AGENTS.md"))), "# project instructions, from before\n");

  // the links, with absolute targets
  link(join(zone, "AGENTS.md"), join(home, ".claude", "CLAUDE.md")); // adopted
  link(join(zone, "skills", "review"), join(home, ".claude", "skills", "review")); // replaced
  link(join(zone, "AGENTS.md"), join(home, ".codex", "AGENTS.md")); // plain
  link(join(zone, "skills", "review"), join(home, ".codex", "skills", "review")); // plain
  link(join(zone, "AGENTS.md"), join(home, ".config", "opencode", "AGENTS.md")); // replaced, but its backup has gone missing
  link(join(zone, "agents", "neon", "AGENTS.md"), join(project, "AGENTS.md")); // replaced
  link(join(zone, "agents", "neon", "AGENTS.md"), join(project, "CLAUDE.local.md")); // plain
  link(join(zone, "agents", "neon", "skills", "deploy"), join(project, ".claude", "skills", "deploy")); // adopted
  // not TDZ's: a real folder and a link to elsewhere at places the old version would have linked
  file(join(project, ".codex", "skills", "deploy", "SKILL.md"), "the person's own, never linked\n");
  link(join(home, "elsewhere"), join(project, ".opencode", "skill", "deploy"));

  file(join(zone, "links.json"), JSON.stringify([
    { at: join(home, ".claude", "CLAUDE.md"), how: "adopt" },
    { at: join(home, ".claude", "skills", "review"), how: "replace", backup: backupOf(join(home, ".claude", "skills", "review")) },
    { at: join(home, ".config", "opencode", "AGENTS.md"), how: "replace", backup: backupOf(join(home, ".config", "opencode", "AGENTS.md")) },
  ], null, 2) + "\n");
  file(join(zone, "agents", "neon", "links.json"), JSON.stringify([
    { at: join(project, ".claude", "skills", "deploy"), how: "adopt" },
    { at: join(project, "AGENTS.md"), how: "replace", backup: backupOf(join(project, "AGENTS.md")) },
  ], null, 2) + "\n");
  return { project, stamp };
}

// ---- a terminal socket client ----------------------------------------------------------------------

export type TermClient = {
  ws: WebSocket;
  /** Control messages received so far, in order. */
  messages: TermServerMessage[];
  /** Terminal bytes received since the last snapshot, as text. */
  output(): string;
  waitFor<K extends TermServerMessage["t"]>(t: K, after?: number): Promise<Extract<TermServerMessage, { t: K }>>;
  waitForOutput(pattern: RegExp | string): Promise<void>;
  type(text: string): void;
  resize(cols: number, rows: number): void;
  /** Off the page's screen, or on it again. */
  tell(where: "background" | "front"): void;
  closed: Promise<{ code: number; reason: string }>;
  close(): Promise<void>;
};

export function connectWs(url: string, origin: string | null): WebSocket {
  return new WebSocket(url, origin === null ? {} : { headers: { origin } });
}

export async function openTerm(server: { origin: string }, sessionId: string): Promise<TermClient> {
  const ws = connectWs(`${server.origin.replace("http", "ws")}/ws/term/${sessionId}`, server.origin);
  const messages: TermServerMessage[] = [];
  let output = "";
  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      output += data.toString();
      return;
    }
    const message = JSON.parse(data.toString()) as TermServerMessage;
    if (message.t === "snapshot") output = "";
    messages.push(message);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })));
  ws.on("error", () => {}); // surfaces as close
  await Promise.race([new Promise((resolve) => ws.once("open", resolve)), closed]);
  const has = (pattern: RegExp | string) => (typeof pattern === "string" ? output.includes(pattern) : pattern.test(output));
  return {
    ws,
    messages,
    closed,
    output: () => output,
    waitFor: (t, after = 0) => until(() => messages.slice(after).find((m) => m.t === t), `a "${t}" message`) as Promise<never>,
    waitForOutput: async (pattern) => {
      await until(() => has(pattern), `output matching ${pattern}`);
    },
    type: (text) => ws.send(Buffer.from(text)),
    resize: (cols, rows) => ws.send(JSON.stringify({ t: "resize", cols, rows })),
    tell: (where) => ws.send(JSON.stringify({ t: where })),
    async close() {
      ws.close();
      await closed;
    },
  };
}

/** The session lists, the usage, the accounts and the settings an events socket has received. */
export async function openEvents(server: { origin: string }): Promise<{ lists: Session[][]; usage: Usage[]; accounts: Account[][]; settings: Settings[]; close(): Promise<void> }> {
  const ws = connectWs(`${server.origin.replace("http", "ws")}/ws/events`, server.origin);
  const lists: Session[][] = [];
  const usage: Usage[] = [];
  const accounts: Account[][] = [];
  const settings: Settings[] = [];
  ws.on("message", (data) => {
    const message = JSON.parse(data.toString()) as EventsMessage;
    if (message.t === "sessions") lists.push(message.sessions);
    else if (message.t === "usage") usage.push(message.usage);
    else if (message.t === "accounts") accounts.push(message.accounts);
    else settings.push(message.settings);
  });
  await new Promise((resolve, reject) => ws.once("open", resolve).once("error", reject));
  return {
    lists,
    usage,
    accounts,
    settings,
    close: () =>
      new Promise((resolve) => {
        ws.once("close", () => resolve());
        ws.close();
      }),
  };
}

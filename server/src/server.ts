// Puts the pieces together: database, session manager, HTTP API, WebSockets.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { homedir } from "node:os";
import { createAccounts } from "./accounts/index.ts";
import { createApp } from "./app.ts";
import type { Config } from "./config.ts";
import { createClock } from "./clock/index.ts";
import type { ClockDeps } from "./clock/index.ts";
import { createMessenger } from "./clock/messenger.ts";
import { createLimitWatch } from "./clock/notice.ts";
import { createClockStore } from "./clock/store.ts";
import { createContext } from "./context/index.ts";
import { DATABASE_FILE, makePrivate } from "./data-dir.ts";
import { createTrash } from "./disk.ts";
import { createKb } from "./kb/index.ts";
import { createAccountStore } from "./db/accounts.ts";
import { openDatabase } from "./db/database.ts";
import { createLocationStore } from "./db/locations.ts";
import { createProfileStore } from "./db/profiles.ts";
import { createSessionStore } from "./db/sessions.ts";
import { createPush } from "./push/index.ts";
import { createAttention } from "./signals/attention.ts";
import { createNotifier } from "./signals/notifier.ts";
import { createAttentionStore } from "./signals/store.ts";
import { createSettingsStore, defaultSettings } from "./db/settings.ts";
import { createGit } from "./git/index.ts";
import type { Guard } from "./guard.ts";
import type { HostApi } from "./sessions/host.ts";
import { hostProcesses } from "./sessions/host-process.ts";
import { createSessionManager } from "./sessions/manager.ts";
import type { SessionManager } from "./sessions/manager.ts";
import { createHookLaunch, saysLimits, writeSignalTool } from "./signals/inject.ts";
import { createTmux } from "./tmux/index.ts";
import { dataFolderProblem } from "./tmux/launch.ts";
import { createUsageStore } from "./db/usage.ts";
import { createUsage } from "./usage/index.ts";
import type { UsageOptions } from "./usage/index.ts";
import { iconFolder } from "../../shared/themes.ts";
import { createEventsHub } from "./ws/events.ts";
import { createHeartbeat } from "./ws/heartbeat.ts";
import { createTermHub } from "./ws/term.ts";
import type { TermHubOptions } from "./ws/term.ts";
import { attachWebSockets } from "./ws/upgrade.ts";

export type ServerOptions = {
  /** Where sessions run. Tests pass an in-memory stand-in. */
  host?: HostApi;
  log?: (message: string) => void;
  term?: TermHubOptions;
  /** The environment sessions inherit; the server's own by default. */
  env?: NodeJS.ProcessEnv;
  /** What "~" means (the CLIs' user-level folders, display paths); the server's own home directory by default. */
  home?: string;
  /** How long a scan for agents is remembered; a few seconds by default. Tests that change folders behind the server's back pass 0. */
  scanCacheMs?: number;
  /** The umask the server was started with, for what belongs to the person: the commands in sessions, worktrees made for them.
   *  Absent (tests, which do not make themselves private): this process's own. */
  userUmask?: number;
  /** How often live sessions' git facts are looked at again, and the pause between the steps of stopping a session inside tmux; tests shorten both. */
  gitRefreshMs?: number;
  tmuxStopStepMs?: number;
  /** Switching accounts: how long Claude is given to end before it is asked again. */
  closeStepMs?: number;
  /** When push messages about "the agent needs you" go out; tests shorten the waits. */
  signals?: { settleMs?: number; minGapMs?: number };
  /** How the CLIs are asked for their usage, and how soon after a page connects; tests ask nobody. */
  usage?: Pick<UsageOptions, "read" | "settleMs" | "now">;
  /** What time it is for the messages that go out later; tests set it. */
  clock?: Pick<ClockDeps, "now" | "tickMs" | "standMs" | "movedMs"> & { stoppedMs?: number };
};

export type RunningServer = {
  port: number;
  manager: SessionManager;
  /** Closes sockets and the database. Sessions keep running in their hosts. */
  close(): Promise<void>;
};

export async function startServer(config: Config, guard: Guard, options: ServerOptions = {}): Promise<RunningServer> {
  const log = options.log ?? ((message: string) => console.error(message));
  makePrivate(config.dataDir);
  const db = openDatabase(join(config.dataDir, DATABASE_FILE));
  makePrivate(config.dataDir); // the files the database just created
  const profiles = createProfileStore(db);
  const locations = createLocationStore(db);
  const sessionsDir = join(config.dataDir, "sessions");
  const settings = createSettingsStore(db, defaultSettings(config.fakeAgents), { tmuxProblem: () => tmux.problem() ?? dataFolderProblem(sessionsDir) });
  const home = options.home ?? homedir();
  const accounts = createAccounts({ store: createAccountStore(db), home, env: options.env ?? process.env, log });
  const trash = createTrash(config.dataDir);
  // The agents and the manager need each other (an agent's live sessions; a session from an agent
  // folder): the agents ask the manager lazily, the manager gets the agents up front. The same
  // goes for the agents and the knowledge bases (a cascade shows them; they are found through the roots).
  const context = createContext({
    db,
    profiles,
    accounts,
    trash,
    home,
    tdzRoot: config.root,
    dataDir: config.dataDir,
    allowOutsideHome: config.allowOutsideHome,
    sessions: () => manager.list(),
    standaloneKbs: () => kb.standalonePaths(),
    scanCacheMs: options.scanCacheMs,
    kbRef: (dir) => kb.sources.ref(dir),
    changed: () => kb.sources.invalidate(),
    env: options.env,
    log,
  });
  const kb = createKb({
    db,
    places: context.places,
    roots: context.roots,
    discovery: context.discovery,
    scope: context.scope,
    settings: context.settings,
    trash,
    home,
    changed: context.discovery.invalidate,
    log,
  });
  const git = createGit({ env: options.env ?? process.env, home, userUmask: options.userUmask, liveFolders: () => manager.liveFolders() });
  const tmux = createTmux({ env: options.env ?? process.env, configuredPath: config.tmuxPath, home, stopStepMs: options.tmuxStopStepMs, log });
  // Where a program in a session reaches this server: the loopback address unless the server listens on one particular
  // address only. The port is the one really listened on (a configured 0 means "any free one").
  let listeningPort = config.port;
  const reachableHost = ["", "0.0.0.0", "::"].includes(config.host) ? "127.0.0.1" : config.host.includes(":") ? `[${config.host}]` : config.host;
  const manager = createSessionManager({
    store: createSessionStore(db),
    profiles,
    locations,
    settings,
    accounts,
    host: options.host ?? hostProcesses(options.userUmask),
    sessionsDir,
    fakeAgentBin: config.fakeAgentBin,
    maxSessions: config.maxSessions,
    env: options.env,
    agents: context.agents,
    hookLaunch: createHookLaunch({ signalTool: writeSignalTool(config.dataDir, config.root), home, env: options.env }),
    serverUrl: () => `http://${reachableHost}:${listeningPort}`,
    git,
    tmux,
    gitRefreshMs: options.gitRefreshMs,
    closeStepMs: options.closeStepMs,
    log,
  });
  // Listening before the sessions are found again, so that what their screens show now is known from the start…
  const attention = createAttention({ manager, store: createAttentionStore(db), log });
  const push = createPush({ db, contact: config.pushContact, allowPrivate: config.pushAllowPrivate, icons: () => iconFolder(settings.get().theme), log });
  // Before anyone can ask: find the sessions that kept running while the server was away.
  await manager.reconcile();
  // …but telling devices only from here on: a question that was already waiting before this start is not news.
  const notifier = createNotifier({ attention, manager, settings, push, settleMs: options.signals?.settleMs, minGapMs: options.signals?.minGapMs });

  const usage = createUsage({ store: createUsageStore(db), settings, accounts, sessions: manager, home, env: options.env ?? process.env, dataDir: config.dataDir, fakeAgentBin: config.fakeAgentBin, log, ...options.usage });
  attention.onRaised((id, kind) => {
    if (kind === "turn-done") usage.turnDone(manager.find(id)?.account);
  });
  manager.onEnded(({ signIn, account }) => {
    if (signIn) usage.signInEnded(account);
  });

  const messenger = createMessenger({ sessions: manager, attention, tmux, now: options.clock?.now });
  const limits = createLimitWatch({ settings, sessions: manager, attention, usage, messenger, saysLimits: (id) => saysLimits(join(sessionsDir, id)), log, now: options.clock?.now, stoppedMs: options.clock?.stoppedMs });
  const clock = createClock({ store: createClockStore(db), settings, sessions: manager, attention, usage, limits, messenger, log, ...options.clock });

  const server = createServer(createApp(config, guard, { manager, profiles, locations, settings, accounts, context, kb, attention, clock, push, git, tmux, usage, home, legacyZone: { zoneDir: config.zoneDir, home }, log }));
  const heartbeat = createHeartbeat();
  const events = createEventsHub(manager, usage, accounts, settings);
  const terms = createTermHub(manager, {
    log,
    onInput(id, chunk) {
      manager.noteInput(id);
      clock.input(id, chunk);
      attention.input(id, chunk);
    },
    ...options.term,
  });
  const detachWebSockets = attachWebSockets(server, guard, heartbeat, { events: events.accept, term: terms.accept });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, config.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (err) {
    notifier.close();
    clock.close();
    limits.close();
    messenger.close();
    attention.close();
    manager.close();
    tmux.close();
    usage.close();
    heartbeat.stop();
    db.close();
    throw err;
  }

  listeningPort = (server.address() as AddressInfo).port;
  let closed = false;
  return {
    port: listeningPort,
    manager,
    async close() {
      if (closed) return;
      closed = true;
      heartbeat.stop();
      events.close();
      terms.close();
      detachWebSockets();
      notifier.close();
      clock.close();
      limits.close();
      messenger.close();
      attention.close();
      manager.close();
      tmux.close();
      usage.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      db.close();
    },
  };
}

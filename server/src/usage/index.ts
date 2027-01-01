// How much of its limits each account has used: which accounts there are, and when they are asked.
// See "Usage" in shared/api.ts; asking one is read.ts.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentKind, Usage, UsageCli, UsageProblem, UsageReading } from "../../../shared/api.ts";
import type { SettingsStore } from "../db/settings.ts";
import type { UsageStore } from "../db/usage.ts";
import type { SessionManager } from "../sessions/manager.ts";
import { readAccount } from "./read.ts";
import type { Account, Answer, ReadOptions } from "./read.ts";

const MINUTE = 60_000;
/** How old a reading may get: with a page connected, when a turn has just ended, when somebody opens the panel. */
const ROUTINE_MS = 10 * MINUTE;
const TURN_DONE_MS = 5 * MINUTE;
const OPENED_MS = 2 * MINUTE;
/** The pause after a failure; it doubles with every further one, up to the longest. Only the refresh button does not wait. */
const RETRY_MS = 5 * MINUTE;
const RETRY_MAX_MS = 60 * MINUTE;
/** How often it is checked what is due. */
const TICK_MS = MINUTE / 2;
/** A page that connects first gets its terminals. */
const SETTLE_MS = 1500;
/** A CLI on "auto" is shown this long after a session with it was last started. */
const IN_USE_MS = 30 * 24 * 60 * MINUTE;

export type UsageOptions = {
  store: UsageStore;
  settings: SettingsStore;
  /** Says which CLIs are in use. */
  sessions: Pick<SessionManager, "inUse" | "onChange">;
  /** The environment sessions inherit. */
  env: NodeJS.ProcessEnv;
  dataDir: string;
  fakeAgentBin: string;
  log: (message: string) => void;
  /** Asks one account; tests pass a stand-in. */
  read?: (account: Account, options: ReadOptions) => Promise<Answer>;
  settleMs?: number;
  now?: () => number;
};

export type UsageService = ReturnType<typeof createUsage>;

type State = {
  reading: UsageReading | null;
  problem: UsageProblem | null;
  /** When it was last asked by this server; null: not yet. */
  triedAt: number | null;
  /** How many tries in a row gave no reading. */
  failures: number;
};

/** For now the ones signed in on this machine, one per CLI. Everything else here takes any number. */
const ACCOUNTS: readonly Account[] = [
  { id: "claude", cli: "claude", name: "Claude", configDir: null },
  { id: "codex", cli: "codex", name: "Codex", configDir: null },
];

export function createUsage(options: UsageOptions) {
  const { store, settings, sessions, log } = options;
  const read = options.read ?? readAccount;
  const now = options.now ?? Date.now;
  const cwd = join(options.dataDir, "usage");
  const states = new Map<string, State>();
  const wanted = new Set<string>();
  const listeners = new Set<() => void>();
  const aborter = new AbortController();
  let current: string | null = null;
  let pages = 0;
  let timers: NodeJS.Timeout[] = [];

  /** The ones that are shown; no other is ever asked. The stand-ins' readings are kept apart from the real ones. */
  function accounts(): Account[] {
    const { fakeAgents, usage } = settings.get();
    const shows = (cli: UsageCli) => usage[cli] === "always" || (usage[cli] === "auto" && sessions.inUse(cli, now() - IN_USE_MS, fakeAgents));
    return ACCOUNTS.filter(({ cli }) => shows(cli)).map((account) => (fakeAgents ? { ...account, id: `fake-${account.id}` } : account));
  }

  function stateOf(id: string): State {
    let state = states.get(id);
    if (!state) states.set(id, (state = { reading: store.get(id), problem: null, triedAt: null, failures: 0 }));
    return state;
  }

  function get(): Usage {
    return {
      fake: settings.get().fakeAgents,
      accounts: accounts().map(({ id, cli, name }) => {
        const { reading, problem } = stateOf(id);
        return { id, cli, name, reading, problem, checking: current === id || wanted.has(id) };
      }),
    };
  }

  const changed = () => listeners.forEach((listener) => listener());

  function isDue(id: string, maxAgeMs: number): boolean {
    const { reading, triedAt, failures } = stateOf(id);
    if (triedAt !== null && failures > 0) return now() - triedAt >= Math.min(RETRY_MS * 2 ** (failures - 1), RETRY_MAX_MS);
    if (!reading) return true;
    const readAt = Date.parse(reading.at);
    const reset = reading.limits.some(({ resetsAt }) => resetsAt !== null && Date.parse(resetsAt) > readAt && Date.parse(resetsAt) <= now());
    return reset || Math.abs(now() - readAt) >= maxAgeMs; // (a reading from the future: the clock was changed)
  }

  function want(due: (account: Account) => boolean) {
    if (aborter.signal.aborted) return;
    const more = accounts().filter((account) => account.id !== current && !wanted.has(account.id) && due(account));
    if (more.length === 0) return;
    for (const { id } of more) wanted.add(id);
    changed();
    if (current === null) void work();
  }

  /** Asks the wanted accounts, one after the other. */
  async function work() {
    for (;;) {
      const account = accounts().find(({ id }) => wanted.has(id));
      if (!account) break;
      wanted.delete(account.id);
      current = account.id;
      const answer = await ask(account);
      current = null;
      if (aborter.signal.aborted) return;
      settle(account, answer);
      changed();
    }
    wanted.clear(); // what is left is no longer shown
  }

  async function ask(account: Account): Promise<Answer> {
    try {
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      return await read(account, { env: options.env, cwd, fakeAgentBin: settings.get().fakeAgents ? options.fakeAgentBin : null, signal: aborter.signal });
    } catch (err) {
      log(`usage of ${account.id} could not be read: ${(err as Error).message}`);
      return { problem: { kind: "failed", detail: "could not be started" } };
    }
  }

  function settle({ id }: Account, answer: Answer) {
    const state = stateOf(id);
    state.triedAt = now();
    if ("reading" in answer) {
      state.reading = { at: new Date(now()).toISOString(), ...answer.reading };
      state.problem = null;
      state.failures = 0;
      return store.save(id, state.reading);
    }
    state.problem = answer.problem;
    state.failures += 1;
    if (answer.problem.kind === "failed") return;
    // Nobody is signed in there any more: the old numbers are no longer anybody's.
    state.reading = null;
    store.remove(id);
  }

  const routine = () => want(({ id }) => isDue(id, ROUTINE_MS));

  const shownNow = () => accounts().map(({ id }) => id).join();
  let shown = shownNow();
  /** Tells the pages when an account has come or gone, because its CLI is now in use or no longer is. */
  function lookAtUse() {
    const next = shownNow();
    if (next === shown) return;
    shown = next;
    changed();
    if (pages > 0) routine();
  }

  const unsubscribe = [
    sessions.onChange(lookAtUse),
    settings.onChange(() => {
      shown = shownNow();
      changed();
      if (pages > 0) routine();
    }),
  ];

  function tick() {
    lookAtUse();
    routine();
  }

  return {
    get,
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** How many pages are connected now. With none, nobody is asked. */
    pagesConnected(count: number) {
      const before = pages;
      pages = aborter.signal.aborted ? 0 : count;
      if (pages > 0 === before > 0) return;
      timers.forEach(clearTimeout);
      timers = pages > 0 ? [setTimeout(routine, options.settleMs ?? SETTLE_MS), setInterval(tick, TICK_MS)] : [];
      timers.forEach((timer) => timer.unref());
      if (pages === 0) wanted.clear();
    },
    /** An agent has finished a turn. */
    turnDone(agent: AgentKind | undefined) {
      if (pages > 0) want(({ id, cli }) => cli === agent && isDue(id, TURN_DONE_MS));
    },
    /** Somebody is looking at the numbers; `refresh`: and wants new ones now. */
    ask(refresh: boolean) {
      want(({ id }) => refresh || isDue(id, OPENED_MS));
    },
    close() {
      aborter.abort();
      unsubscribe.forEach((stop) => stop());
      timers.forEach(clearTimeout);
      timers = [];
      listeners.clear();
    },
  };
}

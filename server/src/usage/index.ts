// How much of its limits each account has used: which accounts there are, and when they are asked.
// See "Usage" in shared/api.ts; asking one is read.ts.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Usage, UsageCli, UsageProblem, UsageReading } from "../../../shared/api.ts";
import type { Accounts } from "../accounts/index.ts";
import { variablesOf } from "../accounts/variables.ts";
import type { AccountRow } from "../db/accounts.ts";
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
  accounts: Pick<Accounts, "rows" | "onChange">;
  /** Says which CLIs are in use, and who is signing in. */
  sessions: Pick<SessionManager, "inUse" | "inAccount" | "onChange">;
  home: string;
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

/** `key`: what its state and its stored reading go by. The stand-ins' are kept apart from the real ones. */
type Shown = AccountRow & { key: string };

export function createUsage(options: UsageOptions) {
  const { store, settings, sessions, home, log } = options;
  const read = options.read ?? readAccount;
  const now = options.now ?? Date.now;
  const cwd = join(options.dataDir, "usage");
  const states = new Map<string, State>();
  const wanted = new Set<string>();
  /** Who waits for a reading, and how old it may be at most (see `since`). */
  let waiting: { key: string; since: number; done: (reading: UsageReading | null) => void }[] = [];
  const listeners = new Set<() => void>();
  const aborter = new AbortController();
  let current: string | null = null;
  let pages = 0;
  let timers: NodeJS.Timeout[] = [];

  /** The ones that are shown; no other is ever asked. */
  function accounts(): Shown[] {
    const { fakeAgents, usage } = settings.get();
    const all = options.accounts.rows();
    const hasAdded = (cli: UsageCli) => all.some((account) => account.cli === cli && account.configDir !== null);
    const shows = (cli: UsageCli) => usage[cli] === "always" || (usage[cli] === "auto" && (hasAdded(cli) || sessions.inUse(cli, now() - IN_USE_MS, fakeAgents)));
    return all.filter(({ cli }) => shows(cli)).map((account) => ({ ...account, key: fakeAgents ? `fake-${account.id}` : account.id }));
  }
  /** Until its sign-in is over there is nothing to ask it. */
  const signingIn = ({ id }: Shown) => sessions.inAccount(id).some((session) => session.signIn);

  function stateOf(key: string): State {
    let state = states.get(key);
    if (!state) states.set(key, (state = { reading: store.get(key), problem: null, triedAt: null, failures: 0 }));
    return state;
  }

  function get(): Usage {
    return {
      fake: settings.get().fakeAgents,
      accounts: accounts().map(({ id, cli, name, color, key }) => {
        const { reading, problem } = stateOf(key);
        return { id, cli, name, color, reading, problem, checking: current === key || wanted.has(key) };
      }),
    };
  }

  const changed = () => listeners.forEach((listener) => listener());

  function isDue({ key }: Shown, maxAgeMs: number): boolean {
    const { reading, triedAt, failures } = stateOf(key);
    if (triedAt !== null && failures > 0) return now() - triedAt >= Math.min(RETRY_MS * 2 ** (failures - 1), RETRY_MAX_MS);
    if (!reading) return true;
    const readAt = Date.parse(reading.at);
    const reset = reading.limits.some(({ resetsAt }) => resetsAt !== null && Date.parse(resetsAt) > readAt && Date.parse(resetsAt) <= now());
    return reset || Math.abs(now() - readAt) >= maxAgeMs; // (a reading from the future: the clock was changed)
  }

  function want(due: (account: Shown) => boolean) {
    if (aborter.signal.aborted) return;
    const more = accounts().filter((account) => account.key !== current && !wanted.has(account.key) && due(account) && !signingIn(account));
    if (more.length === 0) return;
    for (const { key } of more) wanted.add(key);
    changed();
    if (current === null) void work();
  }

  /** Asks the wanted accounts, one after the other. */
  async function work() {
    for (;;) {
      const account = accounts().find(({ key }) => wanted.has(key));
      if (!account) break;
      wanted.delete(account.key);
      current = account.key;
      const answer = await ask(account);
      current = null;
      if (aborter.signal.aborted) return;
      if (options.accounts.rows().some(({ id }) => id === account.id)) settle(account, answer); // (else it was removed meanwhile)
      answerWaiting();
      changed();
    }
    wanted.clear(); // what is left is no longer shown
    answerWaiting();
  }

  /** Tells those who wait for an account that is neither being asked nor about to be: that was the answer. */
  function answerWaiting() {
    const over = waiting.filter(({ key }) => key !== current && !wanted.has(key));
    waiting = waiting.filter((waiter) => !over.includes(waiter));
    for (const { key, since, done } of over) done(readSince(key, since));
  }
  function readSince(key: string, since: number): UsageReading | null {
    const { reading } = stateOf(key);
    const at = reading ? Date.parse(reading.at) : NaN;
    return at >= since && at <= now() ? reading : null; // (one from the future: the clock was changed)
  }

  async function ask(account: Shown): Promise<Answer> {
    try {
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      return await read({ cli: account.cli, variables: variablesOf(account, home) }, { env: options.env, cwd, fakeAgentBin: settings.get().fakeAgents ? options.fakeAgentBin : null, signal: aborter.signal });
    } catch (err) {
      log(`usage of ${account.key} could not be read: ${(err as Error).message}`);
      return { problem: { kind: "failed", detail: "could not be started" } };
    }
  }

  function settle({ key }: Shown, answer: Answer) {
    const state = stateOf(key);
    state.triedAt = now();
    if ("reading" in answer) {
      state.reading = { at: new Date(now()).toISOString(), ...answer.reading };
      state.problem = null;
      state.failures = 0;
      return store.save(key, state.reading);
    }
    state.problem = answer.problem;
    state.failures += 1;
    if (answer.problem.kind === "failed") return;
    // Nobody is signed in there any more: the old numbers are no longer anybody's.
    state.reading = null;
    store.remove(key);
  }

  const routine = () => want((account) => isDue(account, ROUTINE_MS));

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

  function lookAgain() {
    shown = shownNow();
    changed();
    if (pages > 0) routine();
  }

  const unsubscribe = [
    sessions.onChange(lookAtUse),
    settings.onChange(lookAgain),
    options.accounts.onChange(lookAgain),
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
      if (pages === 0) for (const key of wanted) if (!waiting.some((waiter) => waiter.key === key)) wanted.delete(key);
    },
    /** The agent in a session of this account has finished a turn. */
    turnDone(id: string | null | undefined) {
      if (pages > 0) want((account) => account.id === id && isDue(account, TURN_DONE_MS));
    },
    /** A sign-in for this account is over, well or not: somebody is waiting to see which. */
    signInEnded(id: string | null) {
      want((account) => account.id === id);
    },
    /**
     * For a session that waits for its limit to reset: a reading of its account made at `since` or later, asked for now
     * unless there is one. Works with no page connected. Null when there is none to be had, or the account is not shown.
     */
    since(id: string, since: number): Promise<UsageReading | null> {
      const key = accounts().find((account) => account.id === id)?.key;
      if (key === undefined || aborter.signal.aborted) return Promise.resolve(null);
      const known = readSince(key, since);
      if (known) return Promise.resolve(known);
      return new Promise((done) => {
        waiting.push({ key, since, done });
        want((account) => account.key === key);
        answerWaiting(); // (it is not asked while somebody signs in)
      });
    },
    /** Somebody is looking at the numbers; `refresh`: and wants new ones now. */
    ask(refresh: boolean) {
      want((account) => refresh || isDue(account, OPENED_MS));
    },
    close() {
      aborter.abort();
      waiting.forEach(({ done }) => done(null));
      waiting = [];
      unsubscribe.forEach((stop) => stop());
      timers.forEach(clearTimeout);
      timers = [];
      listeners.clear();
    },
  };
}

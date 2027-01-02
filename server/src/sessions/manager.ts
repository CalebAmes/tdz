// The session manager: creates sessions, follows the running ones through their hosts, and settles
// the record when one ends. It owns no terminals — each session lives in its own host process, so
// this module (and the whole server) can stop and start again without disturbing them.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { LAST_LINE_MAX } from "../../../shared/api.ts";
import type { AgentKind, Attention, Session, SessionClock, SwitchCheck, Worktree } from "../../../shared/api.ts";
import { movedPlaces } from "../../../shared/session-order.ts";
import type { Move } from "../../../shared/session-order.ts";
import { steadyTitle } from "../../../shared/titles.ts";
import { isSignIn } from "../accounts/index.ts";
import type { Accounts } from "../accounts/index.ts";
import { repoRoot } from "../config.ts";
import { isDir } from "../disk.ts";
import type { LocationStore } from "../db/locations.ts";
import type { ProfileStore } from "../db/profiles.ts";
import type { SessionRecord, SessionStore } from "../db/sessions.ts";
import type { SettingsStore } from "../db/settings.ts";
import type { AgentLaunch } from "../context/agents.ts";
import { ApiFailure, badInput, notFound, wrongState } from "../errors.ts";
import { ID_PATTERN, randomId } from "../ids.ts";
import { cleanName } from "../names.ts";
import type { Chrome } from "../tmux/chrome.ts";
import { DETACHED_PREFIX, dataFolderProblem, detachedLine, readFinalScreen, rememberTmux, rememberedTmux, tmuxNameFor } from "../tmux/launch.ts";
import type { KnownTmux, TmuxClient } from "../tmux/launch.ts";
import { tmuxEnding } from "../tmux/outcome.ts";
import type { ClientEnd } from "../tmux/outcome.ts";
import { resolveCwd } from "./cwd.ts";
import { createGitFacts, sameGitFacts } from "./git-facts.ts";
import type { HostApi, HostLink, HostMeta, HostState, Snapshot } from "./host.ts";
import { attachShown, plainHookLaunch, planClient, planLaunch } from "./pipeline.ts";
import type { HookLaunch, Launch } from "./pipeline.ts";
import { NAME_MAX, clampCols, clampRows, parseName, planFromInput } from "./request.ts";
import type { Plan } from "./request.ts";
import type { Pane, ShownPane } from "../tmux/list.ts";
import { removeTempSocket } from "./socket-file.ts";
import { createSwitching, isBetween, publicSwitch } from "./switching.ts";
import { atPrompt, titleFor } from "./title.ts";

export { DEFAULT_COLS, DEFAULT_ROWS, clampCols, clampRows, clampSize } from "./request.ts";

/** "Still printing" updates (lastOutputAt / lastLine / title) reach subscribers at most this often. */
const ACTIVITY_INTERVAL_MS = 1000;
/** A host that does not answer is tried again this often, this many times, before the session counts as lost. */
const RECONNECT_DELAY_MS = 250;
const RECONNECT_ATTEMPTS = 8;
/** A live session's git facts (branch, uncommitted changes) are looked at again this often. */
const GIT_REFRESH_MS = 20_000;
/** tmux is asked for the titles and folders of its panes when a session in it has printed something, at most this often and not at once: they change with the output. */
const TMUX_PANES_MS = 5000;
const TMUX_PANES_DELAY_MS = 1000;
/** A new title is stored within this time: a program may set another one every second. */
const STORE_TITLES_MS = 5000;
/** A host that reported its command's end gets this long to leave before another takes its place in the session's folder. */
const HOST_EXIT_WAIT_MS = 8000;
/** How long, after TDZ stopped a session inside tmux and tmux does not say it is gone, its processes are watched: the two steps of a polite stop and a little more. */
const STOP_CONFIRM_MS = 8000;
/** After a session is started inside tmux, tmux is asked for its id (to know it by, whatever it is renamed to) this often, this many times. */
const IDENTIFY_DELAY_MS = 150;
const IDENTIFY_ATTEMPTS = 20;
/** A tmux client that ends is replaced at once — but not more often than this many times within this long (a client that cannot stay is not retried forever). */
const REATTACH_MAX = 4;
const REATTACH_WINDOW_MS = 20_000;

/**
 * Why a session ended, for those who tell the person about it: "stopped" — they asked for it
 * through TDZ; "detached" — its terminal was a tmux client that went away while tmux still has the
 * session; "ended" — everything else (it exited by itself, or was lost).
 */
export type EndReason = "ended" | "stopped" | "detached";

/** What the manager needs from git (server/src/git): facts for the cards, and a worktree to start a session in. */
export type GitPort = {
  facts(dir: string): Promise<Session["git"]>;
  rootOf(dir: string): Promise<string>;
  create(dir: string, branch: string, base: string | null): Promise<Worktree>;
};

/** What the manager needs from tmux (server/src/tmux). */
export type TmuxPort = {
  /** The tmux to start clients with, once the look for it at startup is over; null when there is none. */
  client(): Promise<TmuxClient | null>;
  /**
   * tmux's own id for a session ("$12") — what a client is attached to — or null when there is no
   * such session. `known`: what TDZ noted of the session when it started it; the session is then
   * found whatever it is called by now. Rejects when tmux cannot say.
   */
  find(name: string, known?: KnownTmux | null): Promise<string | null>;
  /** Does this tmux session exist? null: tmux could not say. */
  has(name: string, known?: KnownTmux | null): Promise<boolean | null>;
  /** The pane a session's command runs in, and its first process. Null: cannot be told. */
  paneRef(known: KnownTmux | null, clientPid: number | null): Promise<{ id: string; pid: number } | null>;
  /** What to note of a session TDZ has just started (its id, the processes in its panes); null while tmux does not have it. */
  identify(name: string): Promise<KnownTmux | null>;
  /** What the pane of each tmux client shows, by the client's process. Rejects when tmux cannot say. */
  panesShown(): Promise<Map<number, ShownPane>>;
  /** The rows of a client's screen that are tmux's own (its status line). `id` null: for a session about to be made. */
  chrome(id: string | null): Promise<Chrome>;
  /**
   * Ends the tmux session and what runs in it: hang-up → terminate → kill for "polite", kill at once for "now".
   * What it is showing at that moment is first saved into `screenDir` as the session's last screen.
   */
  end(name: string, known: KnownTmux | null, mode: "polite" | "now", screenDir: string): Promise<void>;
  /** For opening Claude again in the pane it ran in: see server/src/tmux/index.ts. */
  holdPane(name: string, known: KnownTmux | null): Promise<Pane | null>;
  paneNow(paneId: string): Promise<Pane | null>;
  respawnPane(paneId: string, sessionDir: string): Promise<void>;
  letPaneGo(paneId: string): Promise<void>;
};

/** See `reach`. In tmux the pane is the one TDZ started the session with (`known`), or the one its client shows (`clientPid`). */
export type SessionReach = { link: HostLink; tmux: { known: KnownTmux | null; clientPid: number | null } | null };

export type SessionManagerDeps = {
  store: SessionStore;
  profiles: ProfileStore;
  locations: LocationStore;
  settings: SettingsStore;
  accounts: Pick<Accounts, "choose" | "find" | "rows" | "setup" | "moveProblem">;
  host: HostApi;
  /** <dataDir>/sessions — one directory per session, named by its id. */
  sessionsDir: string;
  fakeAgentBin: string;
  /** How many sessions may be starting or running at once. */
  maxSessions: number;
  /** The environment sessions inherit. */
  env?: NodeJS.ProcessEnv;
  /** Turns an agent folder's path into where a session from it starts and what TDZ remembers about launching it. Absent: no agents. */
  agents?: { launch(path: unknown): AgentLaunch };
  /** Step 4 of the launch pipeline (signals/inject.ts). Absent: no hooks, only the environment for signalling. */
  hookLaunch?: HookLaunch;
  /** This server's address as a program on this machine reaches it ("http://127.0.0.1:3333"); asked at each launch. */
  serverUrl?: () => string;
  /** Absent: no git facts, no worktrees. */
  git?: GitPort;
  /** Absent: no tmux. */
  tmux?: TmuxPort;
  gitRefreshMs?: number;
  /** The least time between two looks at the panes in tmux. */
  tmuxPanesMs?: number;
  /** After a STOP that tmux does not confirm: how long the session's own processes are watched before saying "could not confirm". */
  stopConfirmMs?: number;
  /** Switching accounts: the pause between asking Claude to end, asking again and killing it. */
  closeStepMs?: number;
  log?: (message: string) => void;
};

export type Entry = {
  record: SessionRecord;
  viewers: number;
  /** Set while the agent says it is waiting for the person (see "Signals" in shared/api.ts). Lives only as long as the session has a voice (see hasVoice) and this server runs. */
  attention: Attention | null;
  /** The message that is to go to it later ("The clock" in shared/api.ts), for as long as it has a voice. */
  clock: SessionClock | null;
  /** See Session.moved. */
  moved: Session["moved"];
  /** The manager's own connection to the host while the session runs. */
  link: HostLink | null;
  /** Pending launch; never rejects. */
  ready: Promise<void> | null;
  /** Pending "is it still there?" check; never rejects. */
  settling: Promise<void> | null;
  /** Pending "how did it end — did it end at all?" of a tmux session (tmux has to be asked, a new client attached); never rejects. */
  ending: Promise<void> | null;
  /** How TDZ was asked to stop it, once it was. */
  stopped: "polite" | "now" | null;
  /** When new tmux clients were attached to it lately (see REATTACH_MAX). */
  reattached: number[];
  /** Claude is being closed and opened again in another account; never rejects. */
  swap: Promise<void> | null;
  /** What Claude said was running in the background when its last turn ended. Null: it has not said. */
  background: string[] | null;
  /** When somebody last typed into it or changed its size, which both make it paint, and when its last turn ended. 0: not since this server started. */
  touchedAt: number;
  turnEndedAt: number;
};

const isLive = (entry: Entry) => entry.record.status === "starting" || entry.record.status === "running";

/** A session TDZ started inside tmux that is not running here and left no word of how it ended: it may still be in tmux. */
const maybeInTmux = (entry: Entry) => entry.record.tmux?.role === "launch" && !isLive(entry) && entry.record.exitCode === null && entry.record.signal === null;

/**
 * The "detached" fallback: a session TDZ started inside tmux that it has no client on (a new one
 * could not be attached, or tmux did not answer) while nothing says that what runs there has ended.
 * For TDZ's bookkeeping it is over — no host, no terminal; the agent in it is not.
 */
const isDetached = (entry: Entry) => maybeInTmux(entry) && entry.record.lastLine.startsWith(DETACHED_PREFIX);

/** Can what runs in the session still say "I need you"? While it runs — and while it is merely detached. */
const hasVoice = (entry: Entry) => isLive(entry) || isDetached(entry);

/** How a session reads whose tmux session turned out to be gone while TDZ was detached from it, when its pane left no last screen. */
const GONE_LINE = "its tmux session is gone — it ended while TDZ was not attached to it";

const folderName = (path: string) => basename(path) || path;
/** The made-up name as it is now: a shell that went to another folder is named after that one. (One called after its tmux session keeps that name.) */
function madeNow({ madeName, cwd, folder, tmux }: SessionRecord): string {
  const started = cleanName(folderName(cwd));
  if (folder === null || tmux?.role === "attach" || !madeName.endsWith(` · ${started}`)) return madeName;
  return cleanName(madeName.slice(0, madeName.length - started.length) + folderName(folder)).slice(0, NAME_MAX);
}

function toSession(entry: Entry): Session {
  const { originalCommand, socketPath: _socket, signalToken: _token, madeName: _made, number, conversation: _conversation, switching, ...shared } = entry.record;
  const made = madeNow(entry.record);
  return { ...shared, name: shared.named ? shared.name : number === 1 ? made : `${made} ${number}`, viewers: entry.viewers, attention: hasVoice(entry) ? entry.attention : null, clock: hasVoice(entry) ? entry.clock : null, moved: hasVoice(entry) ? entry.moved : null, signIn: isSignIn(originalCommand), switching: publicSwitch(switching) };
}

/** Compares two secrets without telling, through timing, how much of a guess was right. */
function sameSecret(a: string, b: string): boolean {
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** `rel` inside `root`, as far down as folders exist there (a folder git does not track is not in a fresh checkout). */
function matchingFolder(root: string, rel: string): string {
  let dir = root;
  for (const segment of rel.split(sep).filter(Boolean)) {
    const next = join(dir, segment);
    if (!isDir(next)) break;
    dir = next;
  }
  return dir;
}

export type SessionManager = ReturnType<typeof createSessionManager>;

export function createSessionManager(deps: SessionManagerDeps) {
  const { store, profiles, locations, settings, host, sessionsDir, fakeAgentBin } = deps;
  const env = deps.env ?? process.env;
  const log = deps.log ?? (() => {});
  const hookLaunch = deps.hookLaunch ?? plainHookLaunch(join(repoRoot, "bin", "tdz-signal"));
  const entries = new Map<string, Entry>();
  const newEntry = (record: SessionRecord): Entry => ({ record, viewers: 0, attention: null, clock: null, moved: null, link: null, ready: null, settling: null, ending: null, stopped: null, reattached: [], swap: null, background: null, touchedAt: 0, turnEndedAt: 0 });
  for (const record of store.all()) entries.set(record.id, newEntry(record));
  let closed = false;

  // ---- change notification ---------------------------------------------------------------------
  const listeners = new Set<() => void>();
  const stateListeners = new Set<(session: Session, state: HostState) => void>();
  const endedListeners = new Set<(session: Session, why: EndReason) => void>();
  const switchingListeners = new Set<(session: Session) => void>();
  let pendingNow: NodeJS.Immediate | null = null;
  let pendingActivity: NodeJS.Timeout | null = null;
  let lastEmit = 0;

  /** Calls every listener; one that throws is reported and does not stop the others (or the session's bookkeeping). */
  function tell<A extends unknown[]>(all: Set<(...args: A) => void>, ...args: A) {
    for (const listener of all) {
      try {
        listener(...args);
      } catch (err) {
        log(`a session listener failed: ${(err as Error).message}`);
      }
    }
  }

  function emit() {
    if (pendingNow) clearImmediate(pendingNow);
    if (pendingActivity) clearTimeout(pendingActivity);
    pendingNow = pendingActivity = null;
    lastEmit = Date.now();
    tell(listeners);
  }
  /** Something people act on changed (status, name, viewers, size, attention): tell subscribers right away — once per burst. */
  function changed() {
    if (!closed && !pendingNow) pendingNow = setImmediate(emit);
  }
  /** A session printed something: worth showing, but a chatty one must not flood the subscribers. */
  function active() {
    if (closed || pendingNow || pendingActivity) return;
    pendingActivity = setTimeout(emit, Math.max(0, lastEmit + ACTIVITY_INTERVAL_MS - Date.now()));
  }
  const subscribe = <T>(all: Set<T>, listener: T) => {
    all.add(listener);
    return () => {
      all.delete(listener);
    };
  };

  // ---- git facts -------------------------------------------------------------------------------
  /** Where a session works: the project it was given, else where its shell is, else its own folder. */
  const workDir = (record: SessionRecord) => record.project ?? record.folder ?? record.cwd;
  const gitFacts = deps.git
    ? createGitFacts({
        facts: deps.git.facts,
        intervalMs: deps.gitRefreshMs ?? GIT_REFRESH_MS,
        live: () => [...entries.values()].filter(isLive).map((entry) => ({ id: entry.record.id, dir: workDir(entry.record) })),
        found(id, facts, dir) {
          const entry = entries.get(id);
          if (closed || !entry || !isLive(entry) || dir !== workDir(entry.record) || sameGitFacts(entry.record.git, facts)) return;
          entry.record.git = facts;
          store.save(entry.record);
          changed();
        },
      })
    : null;

  // ---- their order -----------------------------------------------------------------------------
  function reorder(move: Move) {
    const places = movedPlaces([...entries.values()].map((entry) => entry.record), move);
    if (places.size === 0) return;
    store.setPlaces(places);
    for (const [id, place] of places) entries.get(id)!.record.place = place;
    changed();
  }

  // ---- names and titles ------------------------------------------------------------------------
  /**
   * Sees to it that no two live sessions share a made-up name: a record whose name and number are
   * taken gets the lowest free number. Asked for when a session comes (back) into the list of live
   * ones, and when a shell went to another folder; otherwise never while it is there, so a number
   * stays the same for as long as people look at it.
   */
  function giveNumber(record: SessionRecord) {
    if (record.named) return;
    const taken = new Set([...entries.values()].filter((other) => other.record !== record && hasVoice(other) && !other.record.named && madeNow(other.record) === madeNow(record)).map((other) => other.record.number));
    if (!taken.has(record.number)) return;
    record.number = 1;
    while (taken.has(record.number)) record.number++;
  }

  const unstoredTitles = new Set<SessionRecord>();
  let titlesTimer: NodeJS.Timeout | null = null;
  function storeTitles() {
    if (titlesTimer) clearTimeout(titlesTimer);
    titlesTimer = null;
    for (const record of unstoredTitles) if (entries.has(record.id)) store.save(record);
    unstoredTitles.clear();
  }
  /** The terminal of a session says `steady` (see shared/titles.ts); true when that gives the session another title. */
  function noteTitle(record: SessionRecord, steady: string): boolean {
    const title = titleFor(steady, record);
    if (title === record.title) return false;
    record.title = title;
    unstoredTitles.add(record);
    titlesTimer ??= setTimeout(storeTitles, STORE_TITLES_MS);
    return true;
  }

  /**
   * A plain shell is where its person took it: the folder shown, the made-up name and the branch go
   * along, all three at once. What it was started in stays: a restart begins there again.
   */
  async function moveTo(entry: Entry, folder: string) {
    const { record } = entry;
    if (!folder.startsWith("/") || folder === (record.folder ?? record.cwd)) return;
    // (tmux says the real path, the person may have chosen the folder by a link to it)
    const there = folder === record.cwd || (await realpath(record.cwd).catch(() => null)) === folder ? null : folder;
    if (there === record.folder) return;
    const git = record.project === null ? await gitFacts?.soon(folder) : record.git;
    if (closed || !isLive(entry)) return;
    const before = madeNow(record);
    record.folder = there;
    record.git = git ?? null; // not known yet: rather no branch than the one of the folder it left
    if (madeNow(record) !== before) {
      record.number = 1;
      giveNumber(record);
    }
    store.save(record);
    changed();
    if (git === undefined) void gitFacts?.refresh();
  }

  let panesLook: NodeJS.Timeout | null = null;
  let panesLookedAt = 0;
  /**
   * What tmux knows of the sessions in it: their titles (a tmux client does not pass them on to
   * its terminal, unless the person set set-titles, and then in a wording of theirs) and where a shell is.
   */
  function lookAtPanes() {
    if (closed || panesLook || !deps.tmux) return;
    const asked = deps.tmux;
    const everyMs = deps.tmuxPanesMs ?? TMUX_PANES_MS;
    panesLook = setTimeout(() => {
      panesLook = null;
      panesLookedAt = Date.now();
      asked.panesShown().then((panes) => {
        if (closed) return;
        for (const entry of entries.values()) {
          const { record } = entry;
          const client = record.tmux && isLive(entry) ? entry.link?.state.childPid : null;
          const pane = client ? panes.get(client) : undefined;
          if (!pane) continue;
          // back at a shell's prompt: the title is what the last program left behind
          const shell = atPrompt(record, pane.command);
          if (noteTitle(record, shell ? "" : steadyTitle(pane.title))) active();
          if (shell) void moveTo(entry, pane.folder);
        }
      }).catch((err: unknown) => log(`tmux did not say what its panes show: ${(err as Error).message}`)); // (what is known stands until the next look)
    }, Math.max(Math.min(TMUX_PANES_DELAY_MS, everyMs), panesLookedAt + everyMs - Date.now()));
    panesLook.unref();
  }

  // ---- following a running session -------------------------------------------------------------
  const dirOf = (id: string) => join(sessionsDir, id);

  function must(id: string): Entry {
    const entry = entries.get(id);
    if (!entry) throw notFound("session");
    return entry;
  }

  /** Forgets a session: its record, its directory (log, final screen) and a socket it may have left in the temp folder. */
  function forget(entry: Entry) {
    const { id, socketPath } = entry.record;
    removeDir(id);
    removeTempSocket(socketPath);
    store.forget(entry.record);
    entries.delete(id);
    changed();
  }
  // A session that was only a window onto somebody's tmux session is not kept once the window is
  // closed (see finish); one left over from before that rule goes now.
  for (const entry of [...entries.values()]) {
    if (entry.record.tmux?.role === "attach" && !isLive(entry)) forget(entry);
  }

  /** The session is over. `state` is the host's last word, if it left one; `ending` what is known beyond it. */
  function finish(entry: Entry, state: HostState | null, ending: ClientEnd & { lastLine?: string | null }, why: EndReason) {
    const record = entry.record;
    record.status = ending.status;
    record.exitCode = ending.status === "exited" ? ending.exitCode : null;
    record.signal = ending.status === "exited" ? ending.signal : null;
    record.exitedAt = (ending.status === "exited" && state?.exitedAt) || new Date().toISOString();
    if (state) {
      record.lastOutputAt = state.lastOutputAt;
      // A command that could not even start printed nothing; the reason is the most useful line to show.
      record.lastLine = (state.error ?? state.lastLine).slice(0, LAST_LINE_MAX);
      record.cols = state.cols;
      record.rows = state.rows;
      if (state.title !== undefined && !record.tmux) noteTitle(record, state.title);
    }
    if (ending.lastLine) record.lastLine = ending.lastLine.slice(0, LAST_LINE_MAX);
    // (a session that is only detached keeps what its agent said: the agent is still there, and still waiting)
    if (!isDetached(entry)) {
      entry.attention = null;
      switching.ended(entry, why === "ended");
    }
    store.save(record);
    const link = entry.link;
    entry.link = null;
    link?.close();
    changed();
    tell(endedListeners, toSession(entry), why);
    // The tmux session, if it is still there, is in the tmux list to attach to again.
    if (record.tmux?.role === "attach") forget(entry);
  }

  // ---- sessions that live in tmux ----------------------------------------------------------------
  const knownTmux = (entry: Entry) => rememberedTmux(dirOf(entry.record.id));

  /** Notes tmux's id for a session just started inside it, and the processes in its panes (see KnownTmux). Tried for a few seconds, in the background. */
  async function learnTmux(entry: Entry) {
    const tmux = entry.record.tmux;
    for (let attempt = 0; tmux && deps.tmux && attempt < IDENTIFY_ATTEMPTS; attempt++) {
      if (closed || !entries.has(entry.record.id) || !isLive(entry)) return;
      const known = await deps.tmux.identify(tmux.name);
      if (known) return rememberTmux(dirOf(entry.record.id), known);
      await delay(IDENTIFY_DELAY_MS);
    }
  }

  /**
   * Is the session's tmux session still there? null: nothing could say. After a STOP by TDZ
   * "tmux did not answer" is not left at that: the processes the session was started with are
   * watched for a while — when they are all gone, so is the session, whatever tmux says or does not.
   */
  async function stillInTmux(entry: Entry, asked: TmuxPort, name: string): Promise<boolean | null> {
    const known = knownTmux(entry);
    const deadline = Date.now() + (deps.stopConfirmMs ?? STOP_CONFIRM_MS);
    for (;;) {
      const alive = await asked.has(name, known);
      if (alive !== null || entry.stopped === null) return alive;
      if (known && !known.panes.some((pid) => host.isAlive(pid))) return false;
      if (closed || Date.now() > deadline) return null;
      await delay(250);
    }
  }

  /**
   * A new tmux client, in a new host, for a session whose tmux session lives on without one: the
   * same session — same id, folder, log, name, attention. Resolves with null when it is attached,
   * else with why not. `previousHost`: the host that just reported its client's end, if any.
   */
  async function reattach(entry: Entry, previousHost: number | null): Promise<string | null> {
    const { record } = entry;
    const tmux = record.tmux;
    if (!tmux || !deps.tmux) return "tmux is not available";
    const now = Date.now();
    entry.reattached = entry.reattached.filter((at) => now - at < REATTACH_WINDOW_MS);
    if (entry.reattached.length >= REATTACH_MAX) return "its tmux client keeps ending";
    entry.reattached.push(now);
    const client = await deps.tmux.client();
    if (client === null) return "tmux is not available";
    // The host on its way out removes the socket file as it leaves: the next one must not be listening there yet.
    for (const deadline = now + HOST_EXIT_WAIT_MS; previousHost !== null && host.isAlive(previousHost); ) {
      if (Date.now() > deadline) return "the host of its previous client did not leave";
      await delay(25);
    }
    const dir = dirOf(record.id);
    try {
      const target = await deps.tmux.find(tmux.name, knownTmux(entry));
      if (target === null) return "the tmux session is gone";
      const chrome = await deps.tmux.chrome(target);
      if (closed || !entries.has(record.id) || !isLive(entry)) return "the session is gone";
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Started where the first client was — the session's folder — and never in the session's own
      // directory: should a tmux take a later client's folder for new windows, it is still the right one.
      const made = planClient(client, target, record, isDir(record.cwd) ? record.cwd : dir, env);
      const state = await host.launch(dir, { id: record.id, file: made.file, args: made.args, cwd: made.cwd, env: made.env, cols: record.cols, rows: record.rows, chrome, socketPath: record.socketPath });
      if (state.status === "exited") return "its tmux client ended at once";
      const stale = entry.link;
      entry.link = null;
      stale?.close();
      let link: HostLink;
      try {
        link = await host.connect(record.socketPath);
      } catch {
        return "its tmux client ended at once"; // (the host that answered a moment ago is gone again: said as what it means, not as a socket error)
      }
      follow(entry, link);
      if (!knownTmux(entry)) void learnTmux(entry);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }

  /**
   * The host reported the command's end (`state` says "exited"), or the host is gone ("lost").
   * For most sessions that is the whole story. A session whose terminal was a tmux client first
   * asks tmux, because the client ending does not mean that what runs in tmux has ended — and a
   * session TDZ started inside tmux IS its tmux session: while that exists the session is running,
   * and all that happens here is that it gets a new client.
   */
  function conclude(entry: Entry, status: "exited" | "lost", state: HostState | null): Promise<void> | void {
    const client: ClientEnd = { status, exitCode: status === "exited" ? (state?.exitCode ?? null) : null, signal: status === "exited" ? (state?.signal ?? null) : null };
    const why = (): EndReason => (entry.stopped === null ? "ended" : "stopped");
    const { id, tmux } = entry.record;
    // Claude ended because it is being opened again: the session has not (see switching.ts, which also deals with a start that fails).
    if (isBetween(entry)) return void letGo(entry);
    if (!tmux || !deps.tmux || state?.error) return finish(entry, state, client, why());
    const asked = deps.tmux;
    const gone = () => closed || !entries.has(id) || !isLive(entry);
    entry.ending ??= (async () => {
      const alive = await stillInTmux(entry, asked, tmux.name);
      if (gone()) return;
      if (tmux.role === "launch" && alive === true && entry.stopped === null) {
        const problem = await reattach(entry, state?.hostPid ?? null);
        if (problem === null || gone()) return;
        // Still running in tmux, but out of TDZ's reach for now: said as it is, to be picked up again later.
        return finish(entry, state, { status: "exited", exitCode: null, signal: null, lastLine: detachedLine(tmux.name, problem) }, "detached");
      }
      const ending = tmuxEnding({ name: tmux.name, role: tmux.role, alive, sessionDir: dirOf(id), stopped: entry.stopped }, client);
      finish(entry, state, ending, ending.detached ? "detached" : why());
    })()
      .catch((err: unknown) => {
        log(`session ${id}: could not work out how it ended: ${(err as Error).message}`);
        if (!gone()) finish(entry, state, client, why());
      })
      .finally(() => {
        entry.ending = null;
      });
    return entry.ending;
  }

  /** Its host is of no more use. */
  function letGo(entry: Entry) {
    const link = entry.link;
    entry.link = null;
    link?.close();
  }

  /**
   * A detached session whose tmux session is gone has ended after all — while TDZ was not
   * looking. Its record says so from now on (it must not go on reading "still running in tmux"):
   * with the exit status and the last screen its run script left, if it got to leave them.
   */
  function settleGone(entry: Entry) {
    const { id, tmux } = entry.record;
    if (!tmux) return;
    const ending = tmuxEnding({ name: tmux.name, role: tmux.role, alive: false, sessionDir: dirOf(id), stopped: null }, { status: "exited", exitCode: null, signal: null });
    finish(entry, null, { ...ending, lastLine: ending.lastLine ?? GONE_LINE }, "ended");
  }

  /**
   * Looks again at an ended session that may still be in tmux (TDZ lost its client and could not
   * attach a new one then, or was not running). `bringBack`: when its tmux session is still
   * there, attach to it — the same session again, running. Either way a detached session whose
   * tmux session is gone is settled as ended. True when the session is running.
   */
  async function lookAgain(entry: Entry, bringBack: boolean): Promise<boolean> {
    const { record } = entry;
    while (entry.ending) await entry.ending; // (another look, or a verdict, is under way: decide on what it leaves)
    if (!maybeInTmux(entry) || !record.tmux || !deps.tmux || closed || !entries.has(record.id)) return isLive(entry);
    const { name } = record.tmux;
    const asked = deps.tmux;
    entry.ending = (async () => {
      const alive = await asked.has(name, knownTmux(entry));
      if (closed || !entries.has(record.id) || isLive(entry)) return;
      if (alive === false && isDetached(entry)) return settleGone(entry);
      if (alive !== true || !bringBack) return;
      if ([...entries.values()].filter(isLive).length >= deps.maxSessions) return;
      record.status = "running";
      record.exitedAt = null;
      giveNumber(record);
      entry.stopped = null;
      entry.reattached = [];
      store.save(record);
      changed();
      const problem = await reattach(entry, null);
      if (problem !== null && entries.has(record.id) && isLive(entry)) {
        finish(entry, null, { status: "exited", exitCode: null, signal: null, lastLine: detachedLine(name, problem) }, "detached");
      }
    })()
      .catch((err: unknown) => log(`session ${record.id}: could not attach to ${name} again: ${(err as Error).message}`))
      .finally(() => {
        entry.ending = null;
      });
    await entry.ending;
    return isLive(entry);
  }
  const revive = (entry: Entry) => lookAgain(entry, true);

  // ---- following a running session -------------------------------------------------------------
  function applyState(entry: Entry, state: HostState) {
    if (state.status === "exited") return void conclude(entry, "exited", state);
    const record = entry.record;
    const important = record.status !== "running" || record.cols !== state.cols || record.rows !== state.rows;
    if (record.cols !== state.cols || record.rows !== state.rows) entry.touchedAt = Date.now();
    const printed = record.lastOutputAt !== state.lastOutputAt || record.lastLine !== state.lastLine;
    if (record.tmux) lookAtPanes();
    const retitled = !record.tmux && state.title !== undefined && noteTitle(record, state.title);
    record.status = "running";
    record.cols = state.cols;
    record.rows = state.rows;
    record.lastOutputAt = state.lastOutputAt;
    record.lastLine = state.lastLine.slice(0, LAST_LINE_MAX);
    // Activity is kept in memory only while the session runs: the host knows it, and it is stored when the session ends.
    if (important) {
      store.save(record);
      changed();
    } else if (printed || retitled) {
      active();
    }
    tell(stateListeners, toSession(entry), state);
  }

  function follow(entry: Entry, link: HostLink) {
    if (closed || !entries.has(entry.record.id) || !isLive(entry)) return link.close();
    entry.link = link;
    link.onState((state) => {
      if (entry.link === link) applyState(entry, state);
    });
    link.onClose(() => {
      if (entry.link !== link) return;
      entry.link = null;
      void settle(entry); // no exit was reported on this connection: find out what happened
    });
    applyState(entry, link.state);
  }

  /**
   * Brings a live session without a host connection back to a known state: connected again, or
   * exited (the host left an exit record), or lost (no record and no host).
   */
  function settle(entry: Entry): Promise<void> {
    entry.settling ??= settleOnce(entry)
      .catch((err: unknown) => log(`session ${entry.record.id}: could not settle: ${(err as Error).message}`))
      .finally(() => {
        entry.settling = null;
      });
    return entry.settling;
  }

  async function settleOnce(entry: Entry) {
    const { id, socketPath } = entry.record;
    const dir = dirOf(id);
    for (let attempt = 1; ; attempt++) {
      await entry.ending; // a verdict on its tmux session (and maybe a new client) is on its way
      if (closed || !entries.has(id) || !isLive(entry) || entry.link) return;
      const state = existsSync(dir) ? host.readState(dir) : null;
      if (state?.status === "exited") return conclude(entry, "exited", state);
      try {
        return follow(entry, await host.connect(socketPath));
      } catch {
        // Not answering. A host that is alive may be just starting or just finishing, so it gets
        // more chances; one whose process is gone will never answer.
      }
      const hostGone = !existsSync(dir) || (state !== null && !host.isAlive(state.hostPid));
      if (hostGone || attempt >= RECONNECT_ATTEMPTS) {
        if (closed || !entries.has(id) || !isLive(entry)) return;
        // It may have exited properly between our look at state.json and the failed connect.
        const last = existsSync(dir) ? host.readState(dir) : null;
        return conclude(entry, last?.status === "exited" ? "exited" : "lost", last);
      }
      await delay(RECONNECT_DELAY_MS);
    }
  }

  // ---- moving a running Claude session to another account ----------------------------------------
  const switching = createSwitching({
    host,
    accounts: deps.accounts,
    tmux: deps.tmux,
    env,
    closeStepMs: deps.closeStepMs,
    log,
    dirOf,
    goesOn: (entry) => !closed && entries.has(entry.record.id),
    full: fullProblem,
    save(entry) {
      if (closed) return;
      store.save(entry.record);
      changed();
    },
    plan({ record }, command, setup, tmux) {
      const now = settings.get();
      // As it was started: a real one stays real, and the hooks TDZ knows its conversation by stay too, whatever the settings say by now.
      const as = { fakeAgents: record.fake, hooks: { ...now.hooks, claude: true } };
      return planLaunch({ id: record.id, sessionDir: dirOf(record.id), token: record.signalToken, command, cwd: resolveCwd(record.cwd), project: record.project, setup, tmux }, { env, settings: as, fakeAgentBin, hookLaunch, serverUrl: deps.serverUrl?.() ?? "" });
    },
    async meta({ record }, made) {
      const chrome = record.tmux ? await deps.tmux?.chrome(null) : undefined;
      return { id: record.id, file: made.file, args: made.args, cwd: made.cwd, env: made.env, cols: record.cols, rows: record.rows, ...(chrome ? { chrome } : {}), socketPath: record.socketPath };
    },
    settle,
    follow(entry, link) {
      follow(entry, link);
      if (entry.record.tmux && !knownTmux(entry)) void learnTmux(entry);
    },
    wake(entry) {
      const { record } = entry;
      record.status = "running";
      record.exitCode = record.signal = record.exitedAt = null;
      giveNumber(record);
      entry.stopped = null;
      entry.reattached = [];
    },
    hush(entry) {
      entry.attention = null;
      tell(switchingListeners, toSession(entry));
    },
  });

  // ---- creating --------------------------------------------------------------------------------
  /** Why no more sessions can be started now; null when they can. */
  function fullProblem(): string | null {
    const live = [...entries.values()].filter(isLive).length;
    return live >= deps.maxSessions ? `${live} sessions are running, which is the limit (maxSessions); stop one first` : null;
  }

  function newId(): string {
    for (;;) {
      const id = randomId();
      if (!entries.has(id) && !existsSync(dirOf(id))) return id;
    }
  }

  /** Removes a session's directory — and only that: the path must be a direct child of the sessions folder. */
  function removeDir(id: string) {
    if (!ID_PATTERN.test(id) || !existsSync(sessionsDir)) return;
    const root = realpathSync(sessionsDir);
    const dir = resolve(root, id);
    if (dirname(dir) !== root || basename(dir) !== id) throw new Error(`refusing to remove ${dir}: not a session directory`);
    rmSync(dir, { recursive: true, force: true });
  }

  /**
   * Step 2 of the pipeline, the part that touches the person's repository: makes the worktree a
   * new session asked for and says where the session is to be and to work. Nothing has been
   * started when this refuses. `made`: the worktree this call created, if it did.
   */
  async function placeFor(plan: Plan): Promise<{ cwd: string; project: string | null; made: string | null }> {
    if (!plan.worktree) return { cwd: plan.cwd, project: plan.project, made: null };
    if (!deps.git) throw badInput("worktrees are not available");
    // The repository is the one around the project (an agent session) or around the folder itself (a plain one).
    // Either way the session works in the same place inside the new checkout as the one it named inside the old.
    const from = plan.project ?? plan.cwd;
    const inside = relative(await deps.git.rootOf(from), from);
    const made = await deps.git.create(from, plan.worktree.branch, plan.worktree.base);
    const there = matchingFolder(made.path, inside);
    return plan.project === null ? { cwd: there, project: null, made: made.path } : { cwd: plan.cwd, project: there, made: made.path };
  }

  let toldTmuxMissing = false;
  /** Step 6's question: through which tmux does this session run, if any? */
  async function tmuxFor(plan: Plan): Promise<TmuxClient | null> {
    // (a sign-in has no use for tmux, which would break the long address it prints into pieces)
    if (!plan.tmux && (!settings.get().tmux || isSignIn(plan.originalCommand))) return null; // tmux is not even asked about
    const client = (await deps.tmux?.client()) ?? null;
    if (plan.tmux) {
      if (client === null) throw wrongState("tmux is not available on this machine (any more)");
      return client;
    }
    const problem = client === null ? "tmux is not available" : dataFolderProblem(deps.sessionsDir);
    if (problem !== null && !toldTmuxMissing) {
      toldTmuxMissing = true;
      log(`${problem}: sessions start without it`);
    }
    return problem === null ? client : null;
  }

  /** Starts a session: the worktree it asked for, the pipeline, the host. */
  async function launch(plan: Plan): Promise<Session> {
    const full = fullProblem();
    if (full !== null) throw wrongState(full);
    const setup = plan.account === null ? "" : deps.accounts.setup(plan.account); // (may refuse: before anything is made)
    const tmuxClient = await tmuxFor(plan);
    const place = await placeFor(plan);
    try {
      return await start(plan, place, tmuxClient, setup);
    } catch (err) {
      // The worktree is the person's now, whatever became of the session: it stays, and they are told where it is.
      if (place.made === null || !(err instanceof ApiFailure)) throw err;
      throw new ApiFailure(err.status, err.message, `${err.reason ?? err.message} — the worktree ${place.made} was made and is still there`);
    }
  }

  async function start(plan: Plan, place: { cwd: string; project: string | null }, tmuxClient: TmuxClient | null, setup: string): Promise<Session> {
    // Known at once for all but the slowest repositories; for those the card fills in a moment later.
    const git = await gitFacts?.soon(place.project ?? place.cwd);

    const id = newId();
    const dir = dirOf(id);
    mkdirSync(dir, { recursive: true, mode: 0o700 }); // terminal logs are private
    const token = randomBytes(24).toString("base64url");
    let tmux: Session["tmux"] = plan.tmux;
    let chrome: Chrome | undefined;
    let made: Launch;
    try {
      if (plan.tmux && tmuxClient !== null && deps.tmux) {
        // A window onto a tmux session that exists: found by its exact name now, attached to by tmux's id for it.
        const target = await deps.tmux.find(plan.tmux.name);
        if (target === null) throw notFound("tmux session");
        chrome = await deps.tmux.chrome(target);
        made = planClient(tmuxClient, target, attachShown(plan.tmux.name), place.cwd, env);
      } else {
        tmux = tmuxClient === null ? null : { name: tmuxNameFor(id), role: "launch" };
        if (tmux) chrome = await deps.tmux?.chrome(null);
        made = planLaunch(
          { id, sessionDir: dir, token, command: plan.originalCommand, cwd: place.cwd, project: place.project, setup, tmux: tmuxClient !== null && tmux ? { client: tmuxClient, name: tmux.name } : null },
          { env, settings: settings.get(), fakeAgentBin, hookLaunch, serverUrl: deps.serverUrl?.() ?? "" },
        );
      }
    } catch (err) {
      removeDir(id);
      throw err instanceof ApiFailure ? err : new ApiFailure(500, "could not start the session", (err as Error).message);
    }
    // Named after its command and folder unless the person gave a name (folder names can hold anything).
    const madeName = plan.madeName ?? (cleanName(`${plan.label} · ${folderName(place.cwd)}`).slice(0, NAME_MAX) || id);
    const record: SessionRecord = {
      id,
      name: plan.name ?? madeName,
      named: plan.name !== null,
      madeName,
      number: 1,
      title: null,
      folder: null,
      agent: plan.agent,
      command: made.command,
      originalCommand: plan.originalCommand,
      profileId: plan.profileId,
      cwd: place.cwd,
      status: "starting",
      exitCode: null,
      signal: null,
      createdAt: new Date().toISOString(),
      exitedAt: null,
      place: Math.max(0, ...[...entries.values()].map((entry) => entry.record.place)) + 1,
      lastOutputAt: null,
      lastLine: "",
      cols: plan.cols,
      rows: plan.rows,
      fake: made.fake,
      agentPath: plan.agentPath,
      agentName: plan.agentName,
      git: git ?? null,
      project: place.project,
      tmux,
      socketPath: host.socketPath(dir, id),
      signalToken: token,
      account: plan.account,
      conversation: null,
      switching: null,
      atLimit: plan.atLimit ?? { autoSwitch: null, autoContinue: null },
    };
    const meta: HostMeta = { id, file: made.file, args: made.args, cwd: made.cwd, env: made.env, cols: plan.cols, rows: plan.rows, ...(chrome ? { chrome } : {}), socketPath: record.socketPath };

    giveNumber(record);
    store.insert(record);
    // The folders the person chose are remembered; where a tmux session happens to be, or a sign-in, is not one of them.
    if (tmux?.role !== "attach" && !isSignIn(plan.originalCommand)) for (const folder of new Set([plan.cwd, place.cwd])) locations.touch(folder);
    const entry = newEntry(record);
    entries.set(id, entry);
    if (plan.restarts !== undefined) reorder({ id, before: plan.restarts });
    changed();
    if (git === undefined) void gitFacts?.refresh();

    const starting = (async () => {
      const state = await host.launch(dir, meta);
      if (state.status === "exited") return conclude(entry, "exited", state); // over before we could look
      try {
        follow(entry, await host.connect(record.socketPath));
      } catch {
        await settle(entry);
      }
    })();
    entry.ready = starting.then(
      () => {},
      () => {},
    ).finally(() => {
      entry.ready = null;
    });

    try {
      await starting;
    } catch (err) {
      // The host itself could not start. Nothing ran, so nothing is worth keeping.
      log(`session ${id}: launch failed: ${(err as Error).message}`);
      entries.delete(id);
      store.remove(id);
      removeDir(id);
      changed();
      throw new ApiFailure(500, "could not start the session", (err as Error).message);
    }
    if (tmux?.role === "launch") void learnTmux(entry);
    // (a window onto a tmux session that was gone again by the time the client got there has left the list already)
    if (!entries.has(id)) throw notFound("tmux session");
    return toSession(entry);
  }

  /** What an ended session was made from, for making another like it. The folders must still be there. */
  function planFromRecord(record: SessionRecord): Plan {
    const still = (path: string, what: string) => {
      try {
        return resolveCwd(path);
      } catch {
        throw wrongState(`its ${what} no longer exists: ${path}`);
      }
    };
    return {
      name: record.named ? record.name : null,
      madeName: record.madeName,
      label: "",
      agent: record.agent,
      originalCommand: record.originalCommand,
      profileId: record.profileId && profiles.find(record.profileId) ? record.profileId : null,
      account: record.account,
      cwd: still(record.cwd, "folder"),
      cols: record.cols,
      rows: record.rows,
      agentPath: record.agentPath,
      agentName: record.agentName,
      project: record.project === null ? null : still(record.project, "project folder"),
      worktree: null,
      tmux: null,
      atLimit: record.atLimit,
      restarts: record.id,
    };
  }

  /** Attach requests in flight, by tmux session name: two at the same moment must end in one session, not two. */
  const attaching = new Map<string, Promise<Session>>();

  // ---- the public face -------------------------------------------------------------------------
  return {
    /** Newest first. (The order on screen is the app's to make, from `place`.) */
    list(): Session[] {
      return [...entries.values()]
        .sort((a, b) => (a.record.createdAt < b.record.createdAt ? 1 : a.record.createdAt > b.record.createdAt ? -1 : a.record.id < b.record.id ? -1 : 1))
        .map(toSession);
    },
    find(id: string): Session | null {
      const entry = entries.get(id);
      return entry ? toSession(entry) : null;
    },
    get(id: string): Session {
      return toSession(must(id));
    },

    /**
     * Was a session with this agent started since `since`, or does one still run (also one that is merely detached)?
     * One that was removed counts like any other; one with the stand-ins only when `fakes` says so.
     */
    inUse(agent: AgentKind, since: number, fakes: boolean): boolean {
      const recent = (at: string | null) => at !== null && Date.parse(at) >= since;
      for (const entry of entries.values()) {
        const { record } = entry;
        if (record.agent === agent && (fakes || !record.fake) && (hasVoice(entry) || recent(record.createdAt))) return true;
      }
      return recent(store.removedStart(agent, false)) || (fakes && recent(store.removedStart(agent, true)));
    },

    /** The sessions running in this account or on their way to or from it, also ones merely detached from. */
    inAccount(account: string): Session[] {
      const isIn = ({ record: { account: now, switching: move } }: Entry) => now === account || (move !== null && move.phase !== "failed" && (move.to === account || move.from === account));
      return [...entries.values()].filter((entry) => isIn(entry) && hasVoice(entry)).map(toSession);
    },

    /** Called when anything in list() changed. Returns the unsubscribe function. */
    onChange: (listener: () => void): (() => void) => subscribe(listeners, listener),
    /** Called with every state a running session's host reports (also the first one after connecting to it, or to a new host of it). */
    onHostState: (listener: (session: Session, state: HostState) => void): (() => void) => subscribe(stateListeners, listener),
    /**
     * Called when a session has ended (exited or lost), with its settled record and why (see
     * EndReason). A session that was only a window onto a tmux session leaves the list right after.
     * One TDZ started inside tmux may end as "detached" — it still has its voice then, see
     * hasVoice — and later either come back (the same session, running) or end for good ("ended").
     */
    onEnded: (listener: (session: Session, why: EndReason) => void): (() => void) => subscribe(endedListeners, listener),

    /** Called when a session's Claude is about to be closed and opened again: it goes on, but what that one said is over. */
    onSwitching: (listener: (session: Session) => void): (() => void) => subscribe(switchingListeners, listener),

    /**
     * After a server start: reconnect to the sessions that were running, settle the ones that are
     * gone — and bring back those that ended here while their tmux session lived on (a detached
     * one whose tmux session is gone by now is settled as ended).
     */
    async reconcile(): Promise<void> {
      // (one whose Claude was being opened again is carried on with in the background: that can take a while)
      await Promise.all([...entries.values()].filter((entry) => isLive(entry) && !isBetween(entry)).map(settle));
      for (const entry of entries.values()) if (isLive(entry)) switching.carryOn(entry);
      await Promise.all([...entries.values()].filter(maybeInTmux).map(revive));
      void gitFacts?.refresh(); // what changed in their folders while the server was away
    },

    async create(body: unknown): Promise<Session> {
      return launch(planFromInput(body, { profiles, agents: deps.agents, accounts: deps.accounts }));
    },

    /**
     * The session whose terminal is on the tmux session `name`: the one TDZ started there (running,
     * or brought back), the one already attached to it, or a new window onto it (`created`).
     * `cwd`: an existing folder to start a new client in. `tmuxId`: tmux's id for the session, when
     * the caller has it: the session TDZ started there is known by it whatever it is called by now
     * (after a rename, its new name must not get a second TDZ session).
     */
    async attachTmux(name: string, cwd: string, size: { cols?: unknown; rows?: unknown }, tmuxId?: string): Promise<{ session: Session; created: boolean }> {
      const cols = clampCols(size.cols);
      const rows = clampRows(size.rows);
      for (;;) {
        const pending = attaching.get(name);
        if (pending) {
          const session = await pending.catch(() => null);
          if (session && entries.has(session.id)) return { session: toSession(must(session.id)), created: false };
          continue; // that one failed or is gone again: look afresh
        }
        const isOn = ({ record }: Entry) => record.tmux?.name === name || (tmuxId !== undefined && record.tmux?.role === "launch" && rememberedTmux(dirOf(record.id))?.id === tmuxId);
        const ours = [...entries.values()].find((entry) => isOn(entry) && (isLive(entry) || maybeInTmux(entry)));
        if (ours && (isLive(ours) || (await revive(ours)))) return { session: toSession(ours), created: false };
        if (attaching.has(name)) continue; // someone got in while we asked tmux
        const plan: Plan = {
          name: null, madeName: cleanName(`tmux · ${name}`).slice(0, NAME_MAX), label: "tmux", agent: "custom", originalCommand: "", profileId: null, account: null,
          cwd, cols, rows, agentPath: null, agentName: null, project: null, worktree: null, tmux: { name, role: "attach" },
        };
        const work = launch(plan).finally(() => attaching.delete(name));
        attaching.set(name, work);
        return { session: await work, created: true };
      }
    },

    /**
     * A session like this ended one. Normally a NEW session (`created`): the pipeline runs again
     * from what was asked then, with today's settings (fake agents, hooks, tmux); the worktree it
     * worked in is simply its folder, so it is reused. A session TDZ started inside tmux whose tmux
     * session is still there is not started again: the same session comes back, with a new client.
     */
    async restart(id: string): Promise<{ session: Session; created: boolean }> {
      const entry = must(id);
      if (isLive(entry)) throw wrongState("the session is still running; stop it first");
      const { record } = entry;
      if (record.tmux?.role === "launch" && deps.tmux) {
        const alive = await deps.tmux.has(record.tmux.name, knownTmux(entry));
        // Starting over while the first run may still be going in tmux would make two of it.
        if (alive === null) throw wrongState(`tmux did not say whether ${record.tmux.name} still exists; try again`);
        if (alive) {
          if (await revive(entry)) return { session: toSession(entry), created: false };
          throw wrongState(`${record.tmux.name} is still running in tmux, but TDZ could not attach to it: ${record.lastLine}`);
        }
        // Gone: the record it leaves behind must not go on saying "still running in tmux".
        if (isDetached(entry)) settleGone(entry);
      }
      return { session: await launch(planFromRecord(record)), created: true };
    },

    /**
     * Asks for the session to end: "polite" escalates hang-up → terminate → kill, "now" kills. The exit arrives as a change.
     * For a session TDZ started inside tmux that means ending the tmux session — that is where the command
     * runs; for one merely attached to a tmux session it means letting go of it (the client ends, tmux carries on).
     */
    async stop(id: string, mode: "polite" | "now"): Promise<Session> {
      const entry = must(id);
      await entry.ready;
      await entry.swap;
      await entry.ending;
      if (isLive(entry) && !entry.link) await settle(entry);
      if (!isLive(entry)) throw wrongState("the session is not running");
      entry.stopped ??= mode;
      const { tmux } = entry.record;
      if (tmux?.role === "launch" && deps.tmux) {
        // Before the client is told to go: a client that ends while its tmux session exists means "attach a new one".
        await deps.tmux.end(tmux.name, knownTmux(entry), mode, dirOf(id)).catch((err: unknown) => log(`session ${id}: could not end the tmux session ${tmux.name}: ${(err as Error).message}`));
      }
      entry.link?.stop(mode);
      return toSession(entry);
    },

    // -- another account --

    switchCheck(id: string): SwitchCheck {
      return switching.check(must(id));
    },
    /** Does its Claude have a command running? Null: that cannot be told. */
    async runsCommands(id: string): Promise<boolean | null> {
      return switching.runsCommands(must(id));
    },
    async switchTo(id: string, body: unknown): Promise<Session> {
      const entry = must(id);
      await entry.ready;
      await entry.ending;
      switching.start(entry, body);
      return toSession(entry);
    },
    dismissSwitch(id: string): Session {
      const entry = must(id);
      switching.dismiss(entry);
      return toSession(entry);
    },
    switchBack(id: string): Session {
      const entry = must(id);
      switching.back(entry);
      return toSession(entry);
    },
    /** See AttentionManager. */
    noteClaude(id: string, claude: unknown, idle: boolean): void {
      const entry = entries.get(id);
      if (entry) switching.note(entry, claude, idle);
    },
    /** Somebody typed into it, or their terminal reported something: what it prints now may be the answer to that. */
    noteInput(id: string): void {
      const entry = entries.get(id);
      if (entry) entry.touchedAt = Date.now();
    },

    /** Gives a session the name the person typed; an empty one takes the typed name away again. */
    rename(id: string, body: unknown): Session {
      const entry = must(id);
      const { record } = entry;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const name = parseName((body as Record<string, unknown>).name);
      record.name = name || record.madeName;
      record.named = name !== "";
      giveNumber(record);
      store.save(record);
      changed();
      return toSession(entry);
    },

    /** Puts a running session right above another one, or below all the running ones. */
    move(id: string, body: unknown): Session {
      const entry = must(id);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const { before } = body as Record<string, unknown>;
      if (before !== null && typeof before !== "string") throw badInput("before must be the id of a session, or null");
      if (before === id) throw badInput("a session cannot go above itself");
      if (!isLive(entry)) throw wrongState("the session is not running");
      if (before !== null) must(before); // (one that has just ended still marks the place)
      reorder({ id, before });
      return toSession(entry);
    },

    /** Forgets an ended session and removes its directory (log, final screen). */
    remove(id: string): void {
      const entry = must(id);
      if (isLive(entry)) throw wrongState("the session is still running; stop it first");
      forget(entry);
    },

    /** The database already unlinked the sessions of a deleted profile; this updates the live copies. */
    profileRemoved(profileId: string): void {
      for (const entry of entries.values()) {
        if (entry.record.profileId !== profileId) continue;
        entry.record.profileId = null;
        changed();
      }
    },

    // -- for signals --

    /** Sets or clears "the agent is waiting for you" of a session that has a voice (it runs, or is merely detached from). Subscribers hear at once. */
    setAttention(id: string, attention: Attention | null): void {
      const entry = entries.get(id);
      if (!entry || !hasVoice(entry)) return;
      const now = entry.attention;
      if (now === attention || (now && attention && now.kind === attention.kind && now.source === attention.source && now.at === attention.at && now.message === attention.message)) return;
      entry.attention = attention;
      changed();
    },

    // -- for the clock --

    /** Sets or clears what is shown of a session's clock, and of its last move to another account. A new object for every change. */
    setClock(id: string, clock: SessionClock | null, moved: Session["moved"]): void {
      const entry = entries.get(id);
      if (!entry || (entry.clock === clock && entry.moved === moved)) return;
      Object.assign(entry, { clock, moved });
      changed();
    },
    /** What this session does at a usage limit: the body of PATCH /api/sessions/:id/limit. */
    chooseAtLimit(id: string, body: unknown): Session {
      const entry = must(id);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const next = { ...entry.record.atLimit };
      const defaults = settings.get();
      for (const name of ["autoSwitch", "autoContinue"] as const) {
        const given = (body as Record<string, unknown>)[name];
        if (given === undefined) continue;
        if (typeof given !== "boolean") throw badInput(`${name} must be true or false`);
        next[name] = given === defaults[name] ? null : given;
      }
      entry.record.atLimit = next;
      store.save(entry.record);
      changed();
      return toSession(entry);
    },
    /** How to reach what runs in a session: its terminal, and for one in tmux what its pane is known by. Null when TDZ has no terminal on it now. */
    reach(id: string): SessionReach | null {
      const entry = entries.get(id);
      if (!entry?.link || entry.record.status !== "running") return null;
      const { link, record: { tmux } } = entry;
      if (!tmux) return { link, tmux: null };
      return { link, tmux: tmux.role === "launch" ? { known: knownTmux(entry), clientPid: null } : { known: null, clientPid: link.state.childPid } };
    },

    /**
     * The session that (id, token) may speak for, else null: a live one — a session TDZ started
     * inside tmux stays live while its tmux session exists, also in the moments it has no client —
     * or one TDZ is merely detached from (the agent in it is still running, and still signalling).
     */
    signalSession(id: unknown, token: unknown): Session | null {
      if (typeof id !== "string" || typeof token !== "string" || token === "") return null;
      const entry = entries.get(id);
      if (!entry || !hasVoice(entry) || entry.record.signalToken === "" || !sameSecret(entry.record.signalToken, token)) return null;
      return toSession(entry);
    },

    // -- for git --

    /** For each live session the folders it works in: its own, and its project's if it has one. */
    liveFolders(): string[][] {
      return [...entries.values()].filter(isLive).map(({ record }) => (record.project === null ? [record.cwd] : [record.cwd, record.project]));
    },

    // -- for the terminal sockets --

    setViewers(id: string, viewers: number): void {
      const entry = entries.get(id);
      if (!entry || entry.viewers === viewers) return;
      entry.viewers = viewers;
      changed();
    },

    /**
     * A connection of the caller's own to a session's host, or null when the session is not
     * running (then finalSnapshot() has its last screen). A host that does not answer is looked
     * into first, so a session that died unnoticed is settled here rather than reported as running
     * — and one whose tmux session lives on gets its new client here, if it has none.
     * `again`: the caller had a connection and lost it. It is told what became of the session, but
     * does not bring back one that was just given up on as "detached" (that is for someone opening it).
     * A connection handed out never starts with "the command has ended" for a session that lives in
     * tmux (see outlivesHost): that case is worked out here first.
     */
    async attach(id: string, again = false): Promise<HostLink | null> {
      const entry = must(id);
      await entry.ready;
      if (!again && maybeInTmux(entry)) await revive(entry);
      for (let failures = 0; ; ) {
        await entry.swap;
        await entry.ending;
        if (!isLive(entry)) return null;
        let link: HostLink;
        try {
          link = await host.connect(entry.record.socketPath);
        } catch (err) {
          if (++failures > 2) throw err;
          // Our own connection is no proof of life either; drop it and check from scratch.
          const own = entry.link;
          entry.link = null;
          own?.close();
          await settle(entry);
          continue;
        }
        if (link.state.status !== "exited" || entry.record.tmux?.role !== "launch") return link;
        // A host on its way out still answers, with its command's end — here the end of a tmux
        // client. What that means for the session (a new client, or how it really ended) is
        // worked out once, for everyone, before anybody is told.
        link.close();
        await conclude(entry, "exited", link.state);
      }
    },

    /** Its Claude is being closed and opened again: what is typed now would reach nobody. */
    isBetween(id: string): boolean {
      const entry = entries.get(id);
      return entry !== undefined && isBetween(entry);
    },

    /**
     * True for a session TDZ started inside tmux, and for one that is being moved to another account. The host of such a session reporting "the
     * command ended" only says that a tmux client ended — with the client's exit code, and
     * "[exited]" as its last screen. Whether the session goes on (with a new client) or how it
     * really ended is the manager's to say: a viewer asks attach() again instead of taking the
     * host's word, and gets the new host — or null, when the record and finalSnapshot() are settled.
     */
    outlivesHost(id: string): boolean {
      const entry = entries.get(id);
      return entry !== undefined && (entry.record.tmux?.role === "launch" || isBetween(entry));
    },

    /** The process of the tmux client a running session's terminal is; null when it is not one, or has none at this moment. */
    tmuxClient(id: string): number | null {
      const entry = must(id);
      return entry.record.tmux && isLive(entry) ? (entry.link?.state.childPid ?? null) : null;
    },

    /**
     * For each live session TDZ started inside tmux: tmux's id for its tmux session (as noted when it
     * started) → the session's id. `alsoDetached`: and for those TDZ is merely detached from.
     */
    tmuxIds(alsoDetached = false): Map<string, string> {
      const ids = new Map<string, string>();
      for (const entry of entries.values()) {
        const known = entry.record.tmux?.role === "launch" && (isLive(entry) || (alsoDetached && isDetached(entry))) ? knownTmux(entry) : null;
        if (known) ids.set(known.id, entry.record.id);
      }
      return ids;
    },

    /**
     * Told what tmux has right now (the list the app asks for every few seconds anyway), for the
     * two things only tmux knows about a session TDZ started there:
     *  - what it is called by now. Somebody may have renamed it (prefix-$, or the agent itself);
     *    Session.tmux.name follows, so "tmux attach -t <name>" copied from the app stays right.
     *  - that it is gone. A session TDZ is detached from reads "still running in tmux" on no
     *    more evidence than that nothing said otherwise; when tmux no longer lists it, tmux is
     *    asked about it in particular, and the session is settled as ended.
     * Never rejects; resolves when the records are in line with the list.
     */
    async noteTmuxList(listed: readonly { id: string; name: string }[]): Promise<void> {
      const asked = deps.tmux;
      if (!asked) return;
      lookAtPanes(); // somebody is looking: also at sessions that have been quiet
      const work: Promise<unknown>[] = [];
      for (const entry of entries.values()) {
        const { record } = entry;
        if (record.tmux?.role !== "launch" || !hasVoice(entry)) continue;
        const { name } = record.tmux;
        const known = knownTmux(entry);
        const byId = known ? listed.find((session) => session.id === known.id) : undefined;
        if (known && byId && byId.name !== name) {
          // The list says the session with the id TDZ noted has another name. Ids start over with
          // the tmux server, so tmux is asked whether it is still the same session (find() looks
          // for the processes it was started with) before the record follows.
          work.push(asked.find(name, known).then((id) => {
            if (id !== byId.id || !entries.has(record.id) || record.tmux?.name !== name) return;
            record.tmux = { ...record.tmux, name: byId.name };
            if (isDetached(entry)) record.lastLine = record.lastLine.replace(` as ${name}`, ` as ${byId.name}`).slice(0, LAST_LINE_MAX);
            store.save(record);
            changed();
          }));
        } else if (!byId && isDetached(entry) && !listed.some((session) => session.name === name)) {
          work.push(lookAgain(entry, false));
        }
      }
      await Promise.all(work.map((done) => done.catch((err: unknown) => log(`could not bring a session in line with the tmux list: ${(err as Error).message}`))));
    },

    /** The last screen of a session that is over: what its pane in tmux showed when it ended, if that was saved; else what the host's terminal showed. */
    finalSnapshot(id: string): Snapshot | null {
      const entry = entries.get(id);
      const dir = dirOf(id);
      if (!entry || !existsSync(dir)) return null;
      const inTmux = entry.record.tmux?.role === "launch" ? readFinalScreen(dir) : null;
      return inTmux ? { cols: entry.record.cols, rows: entry.record.rows, data: inTmux.data } : host.readFinalSnapshot(dir);
    },

    /** Lets go of the hosts (they keep running) and stops notifying. */
    close(): void {
      storeTitles();
      closed = true;
      switching.close();
      if (panesLook) clearTimeout(panesLook);
      if (pendingNow) clearImmediate(pendingNow);
      if (pendingActivity) clearTimeout(pendingActivity);
      gitFacts?.close();
      listeners.clear();
      stateListeners.clear();
      endedListeners.clear();
      switchingListeners.clear();
      for (const entry of entries.values()) {
        const link = entry.link;
        entry.link = null;
        link?.close();
      }
    },
  };
}

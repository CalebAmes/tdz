// The one place that talks to the TDZ server over HTTP. Every /api request carries the
// "X-TDZ: 1" header, which the server requires. The shapes come from shared/api.ts.
import type {
  AbsPath,
  AgentDetail,
  AgentMetaInput,
  AgentRoot,
  AgentSummary,
  ApiError as ApiErrorBody,
  AtLimitChoice,
  ClockInput,
  ContextSettings,
  CreateSessionInput,
  DirListing,
  InstructionDoc,
  LegacyRestoreReport,
  LegacyZone,
  Location,
  NewAgentInput,
  Profile,
  ProfileInput,
  Session,
  SwitchCheck,
  Settings,
  Skill,
  TextFile,
} from '../../shared/api.ts';
import type { KbEntry, KbHit, KbSource } from '../../shared/api.ts';
import type { Account, AccountPlan, PushDevice, PushInfo, Usage } from '../../shared/api.ts';
import type { Move } from '../../shared/session-order.ts';
import type { GitInfo, TmuxLayout, TmuxPane, TmuxSession, TmuxStatus, Worktree } from '../../shared/api.ts';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export type ApiOptions = Omit<RequestInit, 'body'> & {
  /** sent as JSON */
  body?: unknown;
  /** give up after this many milliseconds (default 8000) */
  timeoutMs?: number;
};

/** The server's own words for a failure: its `reason` sentence when it gave one (the `error` beside it is only the kind —
 *  "bad input", "wrong state", "not found" — and says nothing to a person), else the `error`, else a generic line. */
async function failure(res: Response, path: string): Promise<ApiError> {
  try {
    const body = (await res.json()) as Partial<ApiErrorBody>;
    if (typeof body.error === 'string') {
      return new ApiError(typeof body.reason === 'string' && body.reason !== '' ? body.reason : body.error, res.status);
    }
  } catch {
    // not JSON: fall through
  }
  // 502-504 without a body of ours: a proxy in front of TDZ answered because TDZ itself did not
  if (res.status >= 502 && res.status <= 504) return new ApiError('The server is not answering', res.status);
  return new ApiError('HTTP ' + res.status + ' on ' + path, res.status);
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const { body, timeoutMs = 8000, headers, signal, ...rest } = options;
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch('/api' + path, {
    ...rest,
    headers: {
      'X-TDZ': '1',
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) throw await failure(res, path);
  if (res.status === 204) return undefined as T;
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('json')) throw new ApiError('Not JSON from ' + path, res.status);
  return (await res.json()) as T;
}

/** Text to show a person for anything thrown by the functions in this file. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) return 'The server did not answer in time';
  if (err instanceof TypeError) return 'No connection to the server';
  return err instanceof Error ? err.message : String(err);
}

export type Health = {
  name: string;
  version: string;
  /** seconds */
  uptime: number;
  node: string;
  platform: string;
  hostname: string;
  /** ISO timestamp */
  time: string;
};

export async function getHealth(signal?: AbortSignal): Promise<Health> {
  const h = await api<Health>('/health', { signal, timeoutMs: 4000 });
  if (h.name !== 'tdz') throw new ApiError('Something else answered on /api/health', 200);
  return h;
}

const id = (s: string) => encodeURIComponent(s);

// ---- sessions ----
export const listSessions = (signal?: AbortSignal) => api<Session[]>('/sessions', { signal });
export const createSession = (input: CreateSessionInput) => api<Session>('/sessions', { method: 'POST', body: input, timeoutMs: 15000 });
export const renameSession = (sessionId: string, name: string) => api<Session>('/sessions/' + id(sessionId), { method: 'PATCH', body: { name } });
/** Right above session `before`, or below all the running ones (null). */
export const moveSession = ({ id: sessionId, before }: Move) => api<Session>('/sessions/' + id(sessionId) + '/move', { method: 'POST', body: { before } });
/** Polite stop: hang-up, then terminate, then kill. */
export const stopSession = (sessionId: string) => api<Session>('/sessions/' + id(sessionId) + '/stop', { method: 'POST' });
export const killSession = (sessionId: string) => api<Session>('/sessions/' + id(sessionId) + '/kill', { method: 'POST' });
/** Starts a NEW session with the same profile, command, folder and name; answers with the new one. */
export const setClock = (sessionId: string, input: ClockInput) => api<Session>('/sessions/' + id(sessionId) + '/clock', { method: 'PUT', body: input, timeoutMs: 15000 });
/** What this session does at a usage limit, for it alone. What the setting says as well makes it follow the setting again. */
export const chooseAtLimit = (sessionId: string, choice: Partial<Record<keyof AtLimitChoice, boolean>>) => api<Session>('/sessions/' + id(sessionId) + '/limit', { method: 'PATCH', body: choice });
export const cancelClock = (sessionId: string) => api<Session>('/sessions/' + id(sessionId) + '/clock', { method: 'DELETE' });
export const restartSession = (sessionId: string) => api<Session>('/sessions/' + id(sessionId) + '/restart', { method: 'POST', timeoutMs: 15000 });
/** What switching it to another account would meet (see "Switching" in shared/api.ts). */
export const getSwitchCheck = (sessionId: string, signal?: AbortSignal) => api<SwitchCheck>('/sessions/' + id(sessionId) + '/switch', { signal });
export const switchSession = (sessionId: string, account: string, when: 'turn-end' | 'now') => api<Session>('/sessions/' + id(sessionId) + '/switch', { method: 'POST', body: { account, when } });
/** Stops waiting, or puts away what there is to say about a switch. */
export const dismissSwitch = (sessionId: string) => api<Session>('/sessions/' + id(sessionId) + '/switch', { method: 'DELETE' });
/** After one that failed: opens the session again in the account it came from. */
export const switchBack = (sessionId: string) => api<Session>('/sessions/' + id(sessionId) + '/switch/back', { method: 'POST' });
export const deleteSession = (sessionId: string) => api<void>('/sessions/' + id(sessionId), { method: 'DELETE' });

// ---- profiles ----
export const listProfiles = (signal?: AbortSignal) => api<Profile[]>('/profiles', { signal });
export const createProfile = (input: ProfileInput) => api<Profile>('/profiles', { method: 'POST', body: input });
export const updateProfile = (profileId: string, input: Partial<ProfileInput>) => api<Profile>('/profiles/' + id(profileId), { method: 'PATCH', body: input });
export const deleteProfile = (profileId: string) => api<void>('/profiles/' + id(profileId), { method: 'DELETE' });

// ---- locations ----
export const listLocations = (signal?: AbortSignal) => api<Location[]>('/locations', { signal });
/** Forgets a remembered location; the folder itself is never touched. */
export const forgetLocation = (locationId: string) => api<void>('/locations/' + id(locationId), { method: 'DELETE' });
/** Folder-name completion for a typed path. */
export const listDirs = (typed: string, signal?: AbortSignal) => api<DirListing>('/fs/dirs?path=' + encodeURIComponent(typed), { signal });

// ---- settings ----
export const getSettings = (signal?: AbortSignal) => api<Settings>('/settings', { signal });
export const patchSettings = (patch: Partial<Settings>) => api<Settings>('/settings', { method: 'PATCH', body: patch });

// ---- agents, discovered in place: roots, the scan, the cascade, files, skills ----
// Every path is absolute and must be "in scope" (see shared/api.ts); the server refuses anything else.
const q = (name: string, value: string) => '?' + name + '=' + encodeURIComponent(value);

export const getContextSettings = (signal?: AbortSignal) => api<ContextSettings>('/context/settings', { signal });
export const putContextSettings = (settings: ContextSettings) => api<ContextSettings>('/context/settings', { method: 'PUT', body: settings });

/** Points TDZ at a folder of agents; nothing in it is changed. */
export const addAgentRoot = (path: string) => api<AgentRoot>('/agent-roots', { method: 'POST', body: { path } });
/** Forgets a root and TDZ's notes about its agents; the files stay exactly as they are. */
export const forgetAgentRoot = (rootId: string) => api<void>('/agent-roots/' + id(rootId), { method: 'DELETE' });

export type AgentsOverview = { roots: AgentRoot[]; agents: AgentSummary[] };
/** A scan of every root (the server may answer from a cache a few seconds old). */
export const listAgents = (signal?: AbortSignal) => api<AgentsOverview>('/agents', { signal });
/** One agent folder with its cascade, nearest level first. */
export const getAgentDetail = (path: AbsPath, signal?: AbortSignal) => api<AgentDetail>('/agents/detail' + q('path', path), { signal });
/** TDZ's own notes about an agent folder: launch profile or command, note, colour, hidden. */
export const patchAgentMeta = (input: AgentMetaInput) => api<AgentSummary>('/agents/meta', { method: 'PATCH', body: input });
export const createAgent = (input: NewAgentInput) => api<AgentDetail>('/agents', { method: 'POST', body: input });
export type AgentSessionInput = { path: AbsPath; profileId?: string; command?: string; name?: string; cols?: number; rows?: number } & Pick<CreateSessionInput, 'project' | 'worktree'>;
/** Starts a session in the agent's folder. A profile or command given here is remembered for next time, and so is a project. */
export const startAgentSession = (input: AgentSessionInput) => api<Session>('/agents/sessions', { method: 'POST', body: input, timeoutMs: 15000 });

export type FileContent = { file: TextFile; content: string };
export const readFile = (path: AbsPath, signal?: AbortSignal) => api<FileContent>('/files' + q('path', path), { signal });
/** Saves a text file where it is (through a link, the real file). With expectedMtimeMs the server refuses (409) when it changed since. */
export const writeFile = (path: AbsPath, content: string, expectedMtimeMs?: number) =>
  api<TextFile>('/files', { method: 'PUT', body: { path, content, ...(expectedMtimeMs !== undefined ? { expectedMtimeMs } : {}) } });
/** Moves the file to TDZ's trash. */
export const deleteFile = (path: AbsPath) => api<void>('/files' + q('path', path), { method: 'DELETE' });
/** Adds `name` next to `target` as a relative link to it (CLAUDE.md → AGENTS.md). Never overwrites. */
export const linkInstructions = (target: AbsPath, name: string) => api<InstructionDoc>('/files/link', { method: 'POST', body: { target, name } });

export type NewSkillInput = { levelDir: AbsPath; via?: string; name: string; description?: string };
export const createSkill = (input: NewSkillInput) => api<Skill>('/skills', { method: 'POST', body: input });
/** Moves the whole skill folder to TDZ's trash. */
export const deleteSkill = (dir: AbsPath) => api<void>('/skills' + q('dir', dir), { method: 'DELETE' });
export const copySkill = (from: AbsPath, toLevelDir: AbsPath) => api<Skill>('/skills/copy', { method: 'POST', body: { from, toLevelDir } });

/** Links an earlier TDZ version made and that still exist; null when there are none. */
export const getLegacyZone = (signal?: AbortSignal) => api<LegacyZone | null>('/legacy-zone', { signal });
/** Removes every one of those links and puts back what they displaced. A link whose backup is gone is left and reported,
 *  unless its path is in `removeAnyway`: then the link goes and its text stays in the old zone folder. */
export const restoreLegacyZone = (removeAnyway: AbsPath[] = []) =>
  api<LegacyRestoreReport>('/legacy-zone/restore', { method: 'POST', body: removeAnyway.length > 0 ? { removeAnyway } : undefined, timeoutMs: 30000 });

// ---- knowledge bases (the Archive) ----
export const listKbSources = (signal?: AbortSignal) => api<KbSource[]>('/kb/sources', { signal });
/** Registers a folder on its own as a knowledge base; the folder must exist and nothing in it is changed. */
export const addKbSource = (path: string, label?: string) => api<KbSource>('/kb/sources', { method: 'POST', body: { path, ...(label ? { label } : {}) } });
/** Forgets a stand-alone knowledge base; the files stay exactly as they are. */
export const forgetKbSource = (sourceId: string) => api<void>('/kb/sources/' + id(sourceId), { method: 'DELETE' });
/** Makes the knowledge-base folder of an agent (or root) folder that has none yet. */
export const createKb = (levelDir: AbsPath) => api<KbSource>('/kb/create', { method: 'POST', body: { levelDir } });
/** Every file of a knowledge base, sorted by path. */
export const listKbEntries = (sourceId: string, signal?: AbortSignal) => api<KbEntry[]>('/kb/' + id(sourceId) + '/entries', { signal });
export type KbDocument = { entry: KbEntry; content: string };
/** The text of a markdown, HTML or text document. */
export const readKbDoc = (sourceId: string, path: string, signal?: AbortSignal) => api<KbDocument>('/kb/' + id(sourceId) + '/doc' + q('path', path), { signal });
/** Creates or saves a document. With expectedMtimeMs the server refuses (409) when the file changed since — 0 means "only if it does not exist yet". */
export const writeKbDoc = (sourceId: string, path: string, content: string, expectedMtimeMs?: number) =>
  api<KbEntry>('/kb/' + id(sourceId) + '/doc', { method: 'PUT', body: { path, content, ...(expectedMtimeMs !== undefined ? { expectedMtimeMs } : {}) } });
/** Moves the document to TDZ's trash. */
export const deleteKbDoc = (sourceId: string, path: string) => api<void>('/kb/' + id(sourceId) + '/doc' + q('path', path), { method: 'DELETE' });
/** Renames or moves a file inside its knowledge base; 409 when the target exists. */
export const moveKbDoc = (sourceId: string, from: string, to: string) => api<KbEntry>('/kb/' + id(sourceId) + '/move', { method: 'POST', body: { from, to } });
/** Full-text search, at most 50 hits; every word must occur. Without a source, all knowledge bases. */
export const searchKb = (query: string, sourceId?: string, signal?: AbortSignal) =>
  api<KbHit[]>('/kb/search' + q('q', query) + (sourceId ? '&source=' + id(sourceId) : ''), { signal });

// ---- git: the checkout a folder is in, its worktrees and branches ----
// `dir` may be typed the way a session's folder is ("~/code/x"); the answers carry real absolute paths.
/** Null when the folder is not inside a repository. */
export const getGitInfo = (dir: string, signal?: AbortSignal) => api<GitInfo | null>('/git/info' + q('dir', dir), { signal });
/** Every worktree of the repository containing `dir`, the main checkout first. */
export const listWorktrees = (dir: string, signal?: AbortSignal) => api<Worktree[]>('/git/worktrees' + q('dir', dir), { signal });
export type BranchList = { current: string | null; branches: string[] };
/** Local branches, most recently used first. */
export const listBranches = (dir: string, signal?: AbortSignal) => api<BranchList>('/git/branches' + q('dir', dir), { signal });
/** Removes a worktree's folder (never its branch). The server refuses one with uncommitted changes or live sessions unless `force`. */
export const removeWorktree = (path: AbsPath, force = false) => api<void>('/git/worktrees' + q('path', path) + '&force=' + (force ? '1' : '0'), { method: 'DELETE', timeoutMs: 30000 });

// ---- tmux: the sessions on the machine, attaching to one, ending one ----
export type TmuxOverview = { status: TmuxStatus; sessions: TmuxSession[] };
export const getTmux = (signal?: AbortSignal) => api<TmuxOverview>('/tmux', { signal });
/** The pane a session in tmux shows: its text with up to `lines` of history (default: the most there is). An older server answers 404. */
export const getTmuxPane = (sessionId: string, lines?: number) => api<TmuxPane>('/tmux/pane?session=' + id(sessionId) + (lines === undefined ? '' : '&lines=' + lines));
/** Where the panes are on the screen of a session in tmux. An older server answers 404. */
export const getTmuxLayout = (sessionId: string) => api<TmuxLayout>('/tmux/layout?session=' + id(sessionId));
/** A TDZ session whose terminal is a tmux client of `name`; the one that already is, when there is one. */
export const attachTmux = (name: string, size: { cols?: number; rows?: number } = {}) => api<Session>('/tmux/attach', { method: 'POST', body: { name, ...size }, timeoutMs: 15000 });
/** Ends the tmux session itself, and everything running in it. */
export const killTmux = (name: string) => api<void>('/tmux/kill', { method: 'POST', body: { name } });

// ---- signals: the devices that get push messages ----
/** The server's push key and the devices subscribed to it. */
export const getPushInfo = (signal?: AbortSignal) => api<PushInfo>('/push', { signal });
/** Registers this browser's push subscription (the JSON form of a PushSubscription) under a name the person can recognise. */
export const addPushDevice = (subscription: PushSubscriptionJSON, label: string) => api<PushDevice>('/push/subscriptions', { method: 'POST', body: { subscription, label } });
export const removePushDevice = (deviceId: string) => api<void>('/push/subscriptions/' + id(deviceId), { method: 'DELETE' });
/** Sends the test message to one device, or to all of them. The server answers once the push services took it (or refused). */
export const sendTestPush = (deviceId?: string) => api<void>('/push/test', { method: 'POST', body: deviceId ? { id: deviceId } : {}, timeoutMs: 20000 });

// ---- usage ----
export const getUsage = (signal?: AbortSignal) => api<Usage>('/usage', { signal });
/** Somebody is looking: what is not fresh is read again, with `refresh` everything. The readings follow over the events socket. */
export const readUsage = (refresh: boolean) => api<Usage>('/usage/read', { method: 'POST', body: { refresh } });

// ---- accounts ----
export const getAccounts = (signal?: AbortSignal) => api<Account[]>('/accounts', { signal });
export const planAccount = (name: string, signal?: AbortSignal) => api<AccountPlan>('/accounts/plan?name=' + encodeURIComponent(name), { signal });
export const addAccount = (input: { cli: 'claude'; name: string; share: boolean }) => api<Account>('/accounts', { method: 'POST', body: input });
export const renameAccount = (accountId: string, name: string) => api<Account>('/accounts/' + id(accountId), { method: 'PATCH', body: { name } });
export const removeAccount = (accountId: string) => api<void>('/accounts/' + id(accountId), { method: 'DELETE' });
/** A session with the CLI's own sign-in for this account. */
export const signInToAccount = (accountId: string, size: { cols?: number; rows?: number }) => api<Session>('/accounts/' + id(accountId) + '/sign-in', { method: 'POST', body: size, timeoutMs: 15000 });

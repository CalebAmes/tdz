// SAMPLE DATA — nothing in this file is real, and nothing outside the style guide uses it.
// One made-up session per display state, so the SYSTEM page can show every look a session
// card has without anyone having to kill an agent first.
import type { Session } from '../../shared/api.ts';

const loadedAt = Date.now();
const ago = (seconds: number) => new Date(loadedAt - seconds * 1000).toISOString();

const base: Session = {
  id: 'sample',
  name: 'sample',
  named: true,
  title: null,
  folder: null,
  agent: 'claude',
  command: 'claude',
  profileId: null,
  cwd: '~/code/neon-market',
  status: 'running',
  exitCode: null,
  signal: null,
  createdAt: ago(3600),
  exitedAt: null,
  place: 0,
  lastOutputAt: null,
  lastLine: '',
  cols: 120,
  rows: 36,
  viewers: 0,
  fake: false,
  agentPath: null,
  agentName: null,
  attention: null,
  git: null,
  project: null,
  tmux: null,
  account: null,
  signIn: false,
  clock: null,
  switching: null,
  moved: null,
  atLimit: { autoSwitch: null, autoContinue: null },
};

export const SAMPLE_SESSIONS: Session[] = [
  // lastOutputAt far in the future keeps this one "busy" for as long as the page is open
  { ...base, id: 'sample-busy', name: 'refactor-auth', createdAt: ago(8049), lastOutputAt: new Date(loadedAt + 86_400_000).toISOString(), lastLine: '● Edit(src/auth/session.ts) +42 −17', viewers: 2, git: { branch: 'claude/dec02', dirty: true, worktree: true } },
  // the agent says so itself: it needs you (with the hook's words), or its turn is over
  {
    ...base,
    id: 'sample-needs',
    name: 'migrate-db',
    cwd: '~/srv/ramen-api',
    createdAt: ago(760),
    lastOutputAt: ago(95),
    lastLine: 'Do you want to proceed?',
    attention: { kind: 'needs-input', source: 'hook', at: ago(95), message: 'Claude needs your permission to use Bash' },
  },
  { ...base, id: 'sample-turn', name: 'price-watch', agent: 'codex', cwd: '~/agents/neon', createdAt: ago(1900), lastOutputAt: ago(40), lastLine: '› ', clock: { state: 'set', at: ago(-7800), message: 'continue working', auto: false, limit: null, reason: null, stays: false }, attention: { kind: 'turn-done', source: 'hook', at: ago(40), message: '' } },
  // nobody said anything: it has only been quiet for a while
  { ...base, id: 'sample-waiting', name: 'opencode · ramen-api 2', named: false, title: 'Broth price rounding is off by one yen', agent: 'opencode', cwd: '~/srv/ramen-api', createdAt: ago(760), lastOutputAt: ago(252), lastLine: 'Thinking…' },
  // a window onto a tmux session that was there before: STOP reads DETACH; and one that let go of it — nothing ended
  { ...base, id: 'sample-tmux', name: 'tmux · work', agent: 'shell', command: '', cwd: '~/code/neon-market', createdAt: ago(420), lastOutputAt: ago(12), lastLine: 'kai@mac neon-market %', git: { branch: 'main', dirty: false, worktree: false }, tmux: { name: 'work', role: 'attach' } },
  {
    ...base,
    id: 'sample-detached',
    name: 'night-shift',
    cwd: '~/code/neon-market.worktrees/neon-dec02',
    status: 'exited',
    createdAt: ago(9000),
    exitedAt: ago(1500),
    lastLine: 'detached — still running in tmux as tdz-k3x9a2',
    git: { branch: 'neon/dec02', dirty: false, worktree: true },
    project: '~/code/neon-market.worktrees/neon-dec02',
    tmux: { name: 'tdz-k3x9a2', role: 'launch' },
  },
  { ...base, id: 'sample-starting', name: 'scratch', agent: 'custom', command: 'aider', cwd: '~/code/scratch', status: 'starting', createdAt: ago(1), lastLine: '' },
  { ...base, id: 'sample-done', name: 'docs-sweep', agent: 'codex', cwd: '~/code/tdz', status: 'exited', exitCode: 0, createdAt: ago(2823), exitedAt: ago(600), lastLine: '✓ done. 3 files changed' },
  // ended three ways that are not "done": asked to stop (calm), killed (meant, but abrupt), failed by itself (red)
  { ...base, id: 'sample-stopped', name: 'tidy-notes', cwd: '~/notes', status: 'exited', signal: 'SIGHUP', createdAt: ago(5400), exitedAt: ago(300), lastLine: '> ' },
  { ...base, id: 'sample-killed', name: 'stuck-install', agent: 'opencode', cwd: '~/srv/ramen-api', status: 'exited', signal: 'SIGKILL', createdAt: ago(900), exitedAt: ago(120), lastLine: 'npm install …' },
  { ...base, id: 'sample-dead', name: 'night-build', agent: 'shell', command: '', cwd: '~/code/kabukicho-bot', status: 'exited', exitCode: 2, createdAt: ago(21771), exitedAt: ago(60), lastLine: 'make: *** [build] Error 2' },
];

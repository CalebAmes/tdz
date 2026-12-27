// Worktrees and branches as the New Session sheet and the session cards show them.
// Plain TypeScript, no browser or React imports: Node runs the tests directly (git.test.ts).
// The server has the last word on everything here (it runs git); these functions only let the
// page say the same thing a moment earlier, next to the field.
import type { AgentKind, GitInfo, Profile, Session } from '../../../shared/api.ts';

/** Longer than any branch a person types; the server refuses longer ones too. */
export const BRANCH_MAX = 200;

/**
 * Why the server would refuse this as a NEW branch name, in words for the person, or null when
 * it is fine. Two layers, as on the server: TDZ only makes branches out of plain ASCII letters,
 * digits and . _ - / (a name that is safe as a folder on every disk and in every shell), and
 * within those, git's own rules (git check-ref-format --branch).
 */
export function branchNameProblem(name: string): string | null {
  if (name === '') return 'Give the branch a name';
  if (name.length > BRANCH_MAX) return 'Too long (' + BRANCH_MAX + ' characters at most)';
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return 'A new branch name can hold letters, digits, ".", "_", "-" and "/" only';
  if (name.startsWith('-')) return 'A branch name cannot start with -';
  if (name.includes('..')) return 'A branch name cannot contain ..';
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) return 'Slashes go between names: feature/login';
  if (name.endsWith('.')) return 'A branch name cannot end with a dot';
  for (const part of name.split('/')) {
    if (part.startsWith('.')) return 'No part of a branch name may start with a dot';
    if (part.endsWith('.lock')) return 'No part of a branch name may end with .lock';
  }
  if (name === 'HEAD') return 'HEAD is not a name for a branch';
  return null;
}

/** "Claude (resume)" → "claude-resume": plain lower-case ASCII, so the branch is easy to type in any shell. */
const branchWord = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/, '');

/**
 * Why a new branch cannot live beside the branches that exist — git keeps a branch as a file
 * named after it, so "feature" and "feature/login" cannot both be: one would be a file where
 * the other needs a folder. Null when nothing is in the way. Names are compared without regard
 * to case, as the usual Mac disk does.
 */
export function branchClash(name: string, existing: readonly string[]): string | null {
  const wanted = name.toLowerCase();
  for (const branch of existing) {
    const other = branch.toLowerCase();
    if (other === wanted) return 'There is a branch called ' + branch + ' already';
    if (other.startsWith(wanted + '/')) return 'There are branches under ' + name + '/ (' + branch + '), so ' + name + ' itself cannot be a branch';
    if (wanted.startsWith(other + '/')) return branch + ' is a branch, so nothing can be called ' + branch + '/…';
  }
  return null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A branch name to start from: who works there and the day, "neon/dec02" — short enough to
 * type on, different every day, and a folder name one recognises ("neon-dec02"). When that
 * branch exists already (or could not exist beside the ones that do), "-2", "-3"… is added.
 */
export function suggestBranch(who: string, now: Date, taken: readonly string[] = []): string {
  const word = branchWord(who) || 'work';
  // when "neon" is itself a branch nothing can be called "neon/…": the day is joined with a dash instead
  const joint = taken.some((b) => b.toLowerCase() === word) ? '-' : '/';
  const base = word + joint + MONTHS[now.getMonth()] + String(now.getDate()).padStart(2, '0');
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? base : base + '-' + n;
    if (branchClash(name, taken) === null) return name;
  }
  return base; // a hundred of them on one day: the person picks a name
}

const parentOf = (path: string) => path.slice(0, Math.max(1, path.replace(/\/+$/, '').lastIndexOf('/')));
const withoutTrailingSlashes = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') : path);

/**
 * Where the server makes a new worktree for `branch`: next to the main checkout, in
 * "<repo>.worktrees/", under the branch's name with "/" turned into "-" (shared/api.ts, "Worktrees").
 */
export function worktreeRoot(info: Pick<GitInfo, 'mainRoot' | 'repoName'>, branch: string): string {
  const parent = parentOf(info.mainRoot);
  return (parent === '/' ? '' : parent) + '/' + info.repoName + '.worktrees/' + branch.replaceAll('/', '-');
}

/**
 * The folder a plain session started "in a new worktree" lands in: the same sub-folder inside
 * the new worktree as `cwd` is inside its checkout.
 */
export function worktreeFolder(info: Pick<GitInfo, 'root' | 'mainRoot' | 'repoName'>, branch: string, cwd: string): string {
  const at = withoutTrailingSlashes(cwd);
  const sub = at.startsWith(info.root + '/') ? at.slice(info.root.length) : '';
  return worktreeRoot(info, branch) + sub;
}

/** "git · tdz · main · clean" — the quiet line under a folder that is inside a repository. */
export function gitSummary(info: Pick<GitInfo, 'repoName' | 'branch' | 'head' | 'dirty' | 'worktree'>): string[] {
  return ['git', info.repoName + (info.worktree ? ' (worktree)' : ''), branchLabel(info.branch, info.head), info.dirty ? 'uncommitted changes' : 'clean'];
}

/** A branch's name; for a checkout on no branch, the commit it sits on ("@ 3f2a91c"). */
export function branchLabel(branch: string | null, head = ''): string {
  if (branch !== null) return branch;
  return head ? '@ ' + head.slice(0, 7) : 'no branch';
}

/** What a card says in full about a session's checkout when the mark is hovered or read aloud. */
export function gitMarkTitle(git: NonNullable<Session['git']>): string {
  return (
    (git.branch !== null ? 'On branch ' + git.branch : 'On no branch (detached HEAD)') +
    (git.worktree ? ', in a worktree of its own' : '') +
    (git.dirty ? ' · uncommitted changes' : ' · clean')
  );
}

/** True when a profile's command line hands the project folder to the agent itself. */
export const usesProjectPlaceholder = (command: string) => command.includes('{project}');

/**
 * The profile to offer when an agent is started on a project with a command that does not name
 * it: the first profile of the same kind whose command does ("claude · project", which runs
 * claude --add-dir {project}). Null when the command already names the project, or there is no
 * such profile — then the agent can only read $TDZ_PROJECT.
 */
export function projectProfileFor(command: string, kind: AgentKind, profiles: readonly Profile[]): Profile | null {
  if (usesProjectPlaceholder(command)) return null;
  return [...profiles].sort((a, b) => a.sort - b.sort).find((p) => p.agent === kind && usesProjectPlaceholder(p.command)) ?? null;
}

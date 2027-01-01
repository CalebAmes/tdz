import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../../../shared/api.ts';
import { BRANCH_MAX, branchClash, branchLabel, branchNameProblem, projectProfileFor, gitMarkTitle, gitSummary, suggestBranch, usesProjectPlaceholder, worktreeFolder, worktreeRoot } from './git.ts';

test('branch names git accepts pass', () => {
  for (const name of ['main', 'feature/login', 'neon/dec02', 'fix-123', 'a.b', 'JIRA-42_retry', 'x/y/z', 'v1.2', 'Head']) {
    assert.equal(branchNameProblem(name), null, name);
  }
});

test('branch names git refuses are caught, each with a reason', () => {
  const refused = ['', ' ', 'two words', 'tab\there', 'a..b', 'a~1', 'a^', 'a:b', 'what?', 'star*', 'a[0]', 'back\\slash', '@', 'a@{1}', 'user@host', 'café', '日本', 'it\'s', 'a$b', '-flag', '/lead', 'trail/', 'a//b', 'dot.', '.hidden', 'a/.hidden', 'a.lock', 'a.lock/b', 'HEAD', 'x'.repeat(BRANCH_MAX + 1)];
  for (const name of refused) {
    const problem = branchNameProblem(name);
    assert.equal(typeof problem, 'string', JSON.stringify(name) + ' should be refused');
    assert.ok(problem!.length > 5);
  }
  assert.equal(branchNameProblem('x'.repeat(BRANCH_MAX)), null);
});

test('a suggested branch names who and the day, and is itself a valid name', () => {
  const day = new Date(2026, 11, 2, 9, 30);
  assert.equal(suggestBranch('neon', day), 'neon/dec02');
  assert.equal(suggestBranch('Claude (resume)', day), 'claude-resume/dec02');
  assert.equal(suggestBranch('  ', day), 'work/dec02');
  assert.equal(suggestBranch('日本', day), 'work/dec02');
  assert.equal(suggestBranch('neon', new Date(2027, 0, 15)), 'neon/jan15');
  assert.equal(suggestBranch('a'.repeat(60) + ' b', day), 'a'.repeat(24) + '/dec02');
  for (const who of ['neon', 'Claude (resume)', '..', '-x-', 'a.lock']) assert.equal(branchNameProblem(suggestBranch(who, day)), null, who);
});

test('a suggestion steps past branches that exist, whatever their case', () => {
  const day = new Date(2026, 11, 2);
  assert.equal(suggestBranch('neon', day, ['main', 'neon/dec02']), 'neon/dec02-2');
  assert.equal(suggestBranch('neon', day, ['Neon/Dec02', 'neon/dec02-2']), 'neon/dec02-3');
  assert.equal(suggestBranch('neon', day, ['neon/dec01']), 'neon/dec02');
});

const repo = { root: '/Users/kai/code/tdz', mainRoot: '/Users/kai/code/tdz', repoName: 'tdz' };

test('a new worktree goes next to the main checkout, slashes in the branch become dashes', () => {
  assert.equal(worktreeRoot(repo, 'neon/dec02'), '/Users/kai/code/tdz.worktrees/neon-dec02');
  assert.equal(worktreeRoot(repo, 'fix'), '/Users/kai/code/tdz.worktrees/fix');
  assert.equal(worktreeRoot({ mainRoot: '/repo', repoName: 'repo' }, 'a/b/c'), '/repo.worktrees/a-b-c');
});

test('the session lands in the same sub-folder of the new worktree', () => {
  assert.equal(worktreeFolder(repo, 'fix', '/Users/kai/code/tdz'), '/Users/kai/code/tdz.worktrees/fix');
  assert.equal(worktreeFolder(repo, 'fix', '/Users/kai/code/tdz/web/src/'), '/Users/kai/code/tdz.worktrees/fix/web/src');
  // started from inside a linked worktree: the new one still goes next to the MAIN checkout
  const linked = { root: '/Users/kai/code/tdz.worktrees/old', mainRoot: '/Users/kai/code/tdz', repoName: 'tdz' };
  assert.equal(worktreeFolder(linked, 'new', '/Users/kai/code/tdz.worktrees/old/web'), '/Users/kai/code/tdz.worktrees/new/web');
  // a folder that is not below the checkout (should not happen) gets the worktree's top
  assert.equal(worktreeFolder(repo, 'fix', '/elsewhere'), '/Users/kai/code/tdz.worktrees/fix');
});

test('the one-line summary of a checkout', () => {
  assert.deepEqual(gitSummary({ repoName: 'tdz', branch: 'main', head: 'abc1234def', dirty: false, worktree: false }), ['git', 'tdz', 'main', 'clean']);
  assert.deepEqual(gitSummary({ repoName: 'tdz', branch: null, head: '3f2a91c0ffee', dirty: true, worktree: true }), ['git', 'tdz (worktree)', '@ 3f2a91c', 'uncommitted changes']);
});

test('branch labels and the words behind a card mark', () => {
  assert.equal(branchLabel('main'), 'main');
  assert.equal(branchLabel(null, '3f2a91c0ffee'), '@ 3f2a91c');
  assert.equal(branchLabel(null), 'no branch');
  assert.equal(gitMarkTitle({ branch: 'neon/dec02', dirty: true, worktree: true }), 'On branch neon/dec02, in a worktree of its own · uncommitted changes');
  assert.equal(gitMarkTitle({ branch: null, dirty: false, worktree: false }), 'On no branch (detached HEAD) · clean');
});

test('a profile that names {project} hands the folder to the agent', () => {
  assert.equal(usesProjectPlaceholder('claude --add-dir {project}'), true);
  assert.equal(usesProjectPlaceholder('claude'), false);
  assert.equal(usesProjectPlaceholder(''), false);
});

test('a new branch cannot share a name, or a path, with one that exists', () => {
  const existing = ['main', 'feature/login', 'Fix/Lanterns'];
  assert.equal(branchClash('neon/dec02', existing), null);
  assert.equal(branchClash('feature/prices', existing), null);
  assert.equal(branchClash('features', existing), null);
  assert.match(branchClash('main', existing)!, /a branch called main already/);
  // "feature" would be a file where "feature/login" needs a folder
  assert.match(branchClash('feature', existing)!, /branches under feature\//);
  // and nothing can live under a branch that is itself a file
  assert.match(branchClash('main/x', existing)!, /main is a branch/);
  assert.match(branchClash('feature/login/retry', existing)!, /feature\/login is a branch/);
  // a disk that ignores case keeps one file for both spellings
  assert.match(branchClash('fix/lanterns', existing)!, /Fix\/Lanterns already/);
  assert.match(branchClash('FIX', existing)!, /branches under FIX\//);
});

test('a suggestion also steps past a name that would collide by path', () => {
  const day = new Date(2026, 11, 2);
  assert.equal(suggestBranch('claude', day, ['claude/dec02/wip']), 'claude/dec02-2');
  // "neon" is itself a branch: nothing can be called "neon/…", so the day is joined with a dash
  assert.equal(suggestBranch('neon', day, ['neon']), 'neon-dec02');
  assert.equal(suggestBranch('neon', day, ['Neon', 'neon-dec02']), 'neon-dec02-2');
  for (const taken of [['neon'], ['neon/dec02'], ['neon/dec02/x'], ['neon', 'neon-dec02']]) assert.equal(branchClash(suggestBranch('neon', day, taken), taken), null);
});

test('an agent started on a project is offered the profile of its kind that names the project', () => {
  const profile = (id: string, agent: Profile['agent'], command: string, sort: number): Profile => ({ id, name: id, agent, command, account: null, builtin: true, sort });
  const profiles = [profile('claude', 'claude', 'claude', 0), profile('codex', 'codex', 'codex', 3), profile('claude-project-2', 'claude', 'claude -c --add-dir {project}', 9), profile('claude-project', 'claude', 'claude --add-dir {project}', 2)];
  assert.equal(projectProfileFor('claude', 'claude', profiles)?.id, 'claude-project');
  assert.equal(projectProfileFor('claude -r', 'claude', profiles)?.id, 'claude-project');
  // a command that names the project already needs no other
  assert.equal(projectProfileFor('claude --add-dir {project}', 'claude', profiles), null);
  // no profile of that kind hands a project over
  assert.equal(projectProfileFor('codex', 'codex', profiles), null);
  assert.equal(projectProfileFor('claude', 'claude', []), null);
});

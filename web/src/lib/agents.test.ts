import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentRoot, AgentSummary, ContextLevel, InstructionDoc, Skill } from '../../../shared/api.ts';
import {
  agentBadges,
  agentPagePath,
  baseName,
  buildAgentTrees,
  cliOfKind,
  cliReads,
  cliReadsText,
  docNames,
  expandHome,
  filePagePath,
  filterAgents,
  formatBytes,
  hasLaunch,
  firstLines,
  isEmptyLevel,
  isInside,
  isValidFileName,
  isValidSkillName,
  levelLabel,
  levelSummary,
  MAX_INDENT,
  relPathProblem,
  rootHabit,
  skillOfFile,
  truncateMiddle,
} from './agents.ts';

const ROOT: AgentRoot = { id: 'r1', path: '/home/kai/agents', display: '~/agents', label: 'agents', exists: true, addedAt: '2026-12-01T10:00:00.000Z' };

function agent(relPath: string, over: Partial<AgentSummary> = {}): AgentSummary {
  const path = relPath === '' ? ROOT.path : ROOT.path + '/' + relPath;
  return {
    path,
    display: path.replace('/home/kai', '~'),
    name: baseName(path),
    rootId: ROOT.id,
    relPath,
    depth: relPath === '' ? 0 : relPath.split('/').length,
    hasInstructions: true,
    skillCount: 0,
    hasKb: false,
    profileId: null,
    command: null,
    account: null,
    kind: 'custom',
    note: '',
    color: '#ff4a3d',
    hidden: false,
    liveSessions: 0,
    project: null,
    mcpCount: 0,
    ...over,
  };
}

const doc = (over: Partial<InstructionDoc>): InstructionDoc => ({ path: '/home/kai/agents/AGENTS.md', display: '~/agents/AGENTS.md', size: 88, mtimeMs: 1, names: ['AGENTS.md'], missingNames: [], editable: true, ...over });
const skill = (dir: string, over: Partial<Skill> = {}): Skill => ({ name: baseName(dir), description: '', dir, display: dir.replace('/home/kai', '~'), via: ['skills'], files: [], editable: true, ...over });
const level = (over: Partial<ContextLevel>): ContextLevel => ({ dir: '/home/kai/agents', display: '~/agents', kind: 'root', instructions: [], skills: [], kb: null, brokenLinks: [], newSkill: { via: 'skills', links: [] }, ...over });

// ---- routes ----

test('routes carry absolute paths in the query string, whatever characters the folder has', () => {
  assert.equal(agentPagePath('/home/kai/agents/neon'), '/agents/view?path=%2Fhome%2Fkai%2Fagents%2Fneon');
  const odd = '/home/kai/my agents/50% #1?';
  assert.equal(new URL('http://x' + agentPagePath(odd)).searchParams.get('path'), odd);
  const url = new URL('http://x' + filePagePath(odd + '/AGENTS.md', odd));
  assert.equal(url.pathname, '/agents/edit');
  assert.equal(url.searchParams.get('path'), odd + '/AGENTS.md');
  assert.equal(url.searchParams.get('agent'), odd);
  assert.equal(new URL('http://x' + filePagePath('/a/b.md')).searchParams.has('agent'), false);
});

// ---- paths ----

test('path helpers', () => {
  assert.equal(baseName('/home/kai/agents/neon'), 'neon');
  assert.equal(baseName('/home/kai/agents/'), 'agents');
  assert.equal(baseName('~/.claude/CLAUDE.md'), 'CLAUDE.md');
  assert.equal(isInside('/a/b/c', '/a/b'), true);
  assert.equal(isInside('/a/b', '/a/b'), true);
  assert.equal(isInside('/a/bc', '/a/b'), false, 'a name that merely starts the same is not inside');
  assert.equal(expandHome('~/.claude/CLAUDE.md', '/Users/kai'), '/Users/kai/.claude/CLAUDE.md');
  assert.equal(expandHome('~', '/Users/kai'), '/Users/kai');
  assert.equal(expandHome('/etc/claude.md', '/Users/kai'), '/etc/claude.md');
});

test('a long path is cut in the middle and keeps its last folder whole', () => {
  assert.equal(truncateMiddle('~/agents/neon', 26), '~/agents/neon', 'short paths are left alone');
  const long = '~/agents/clients/acme-industries/research/neon';
  const cut = truncateMiddle(long, 26);
  assert.equal(cut.length, 26);
  assert.ok(cut.startsWith('~/agents/'), cut);
  assert.ok(cut.endsWith('/neon'), cut);
  assert.ok(cut.includes('…'));
  // a last segment longer than the room cannot be kept whole: still the right length, still both ends
  const wide = '~/a/' + 'x'.repeat(60);
  assert.equal(truncateMiddle(wide, 20).length, 20);
  assert.ok(truncateMiddle(wide, 20).startsWith('~/a/'));
});

// ---- the tree ----

test('the example layout: root first, children under it, team/sake drawn under the root with "team/" as its way', () => {
  // the server's list in no particular order; team itself holds no context and is not in it
  const agents = [agent('team/sake'), agent('ramen'), agent(''), agent('neon', { liveSessions: 2 })];
  const [tree] = buildAgentTrees([ROOT], agents, false);
  assert.ok(tree);
  assert.deepEqual(
    tree.rows.map((r) => [r.agent.relPath, r.indent, r.via]),
    [
      ['', 0, ''],
      ['neon', 1, ''],
      ['ramen', 1, ''],
      ['team/sake', 1, 'team/'],
    ],
  );
  assert.equal(tree.live, 2);
  assert.equal(tree.hidden, 0);
});

test('an agent inside an agent is indented under it, and the indent is capped', () => {
  const agents = [agent(''), agent('a'), agent('a/b'), agent('a/b/c'), agent('a/b/c/d'), agent('a/b/c/d/e'), agent('z')];
  const [tree] = buildAgentTrees([ROOT], agents, false);
  assert.deepEqual(tree!.rows.map((r) => r.indent), [0, 1, 2, 3, MAX_INDENT, MAX_INDENT, 1]);
  assert.ok(tree!.rows.every((r) => r.via === ''));
});

test('hidden agents are left out and counted; their children move up and say where they live', () => {
  const agents = [agent(''), agent('team', { hidden: true, liveSessions: 1 }), agent('team/sake'), agent('neon')];
  const [closed] = buildAgentTrees([ROOT], agents, false);
  assert.deepEqual(closed!.rows.map((r) => [r.agent.relPath, r.indent, r.via]), [['', 0, ''], ['neon', 1, ''], ['team/sake', 1, 'team/']]);
  assert.equal(closed!.hidden, 1);
  assert.equal(closed!.live, 1, 'sessions of hidden agents still count for the root');
  const [open] = buildAgentTrees([ROOT], agents, true);
  assert.deepEqual(open!.rows.map((r) => [r.agent.relPath, r.indent, r.via]), [['', 0, ''], ['neon', 1, ''], ['team', 1, ''], ['team/sake', 2, '']]);
  assert.equal(open!.hidden, 0);
});

test('each root gets its own tree, in the order given, even when it has no agents', () => {
  const other: AgentRoot = { ...ROOT, id: 'r2', path: '/home/kai/work', display: '~/work', label: 'work' };
  const trees = buildAgentTrees([other, ROOT], [agent(''), agent('neon')], false);
  assert.deepEqual(trees.map((t) => [t.root.id, t.rows.length]), [['r2', 0], ['r1', 2]]);
});

test('siblings sort by name, numbers as numbers, case ignored', () => {
  const [tree] = buildAgentTrees([ROOT], [agent(''), agent('b10'), agent('B2'), agent('a')], false);
  assert.deepEqual(tree!.rows.map((r) => r.agent.relPath), ['', 'a', 'B2', 'b10']);
});

test('badges and launch', () => {
  assert.deepEqual(agentBadges({ hasInstructions: true, skillCount: 2, hasKb: true }), ['instructions', '2 skills', 'kb']);
  assert.deepEqual(agentBadges({ hasInstructions: false, skillCount: 1, hasKb: false }), ['1 skill']);
  assert.deepEqual(agentBadges({ hasInstructions: false, skillCount: 0, hasKb: false }), []);
  assert.equal(hasLaunch({ profileId: null, command: null }), false);
  assert.equal(hasLaunch({ profileId: null, command: '  ' }), false);
  assert.equal(hasLaunch({ profileId: 'claude', command: null }), true);
  assert.equal(hasLaunch({ profileId: null, command: 'claude --model opus' }), true);
});

test('filtering agents: every word must match name, folder or note', () => {
  const agents = [agent('neon', { note: 'watches the market' }), agent('team/sake'), agent('ramen')];
  assert.deepEqual(filterAgents(agents, '').map((a) => a.name), ['neon', 'sake', 'ramen']);
  assert.deepEqual(filterAgents(agents, 'TEAM').map((a) => a.name), ['sake']);
  assert.deepEqual(filterAgents(agents, 'market ne').map((a) => a.name), ['neon']);
  assert.deepEqual(filterAgents(agents, 'market sake'), []);
});

// ---- the cascade ----

test('cascade labels: this agent, folders above, the root, each CLI', () => {
  assert.deepEqual(levelLabel(level({ kind: 'agent', dir: '/home/kai/agents/team/sake' }), 0), { role: 'THIS AGENT', name: 'sake', alsoRoot: false });
  assert.deepEqual(levelLabel(level({ kind: 'parent', dir: '/home/kai/agents/team' }), 1), { role: 'FOLDER ABOVE', name: 'team', alsoRoot: false });
  assert.deepEqual(levelLabel(level({ kind: 'root', dir: '/home/kai/agents' }), 2), { role: 'ROOT', name: 'agents', alsoRoot: false });
  assert.deepEqual(levelLabel(level({ kind: 'global', dir: '/home/kai/.claude', cli: 'claude' }), 3), { role: 'GLOBAL', name: 'claude', alsoRoot: false });
  // the root's own page: the server calls level 0 "agent" there too, the page knows it is a root
  assert.deepEqual(levelLabel(level({ kind: 'agent', dir: '/home/kai/agents' }), 0, true), { role: 'THIS AGENT', name: 'agents', alsoRoot: true });
});

test('an empty folder on the way up is a thin link; anything in it makes it a level', () => {
  assert.equal(isEmptyLevel(level({})), true);
  assert.equal(isEmptyLevel(level({ instructions: [doc({})] })), false);
  assert.equal(isEmptyLevel(level({ skills: [skill('/home/kai/agents/skills/review')] })), false);
  assert.equal(isEmptyLevel(level({ kb: { id: 'k', dir: '/home/kai/agents/kb', display: '~/agents/kb', docs: 0 } })), false);
  assert.equal(isEmptyLevel(level({ brokenLinks: [{ name: 'CLAUDE.md', target: 'MISSING.md' }] })), false, 'a link leading nowhere is worth a card');
});

test('what the CLI the agent starts with reads in a folder', () => {
  const claudeOnly = doc({ names: ['CLAUDE.md'] });
  const both = doc({ names: ['AGENTS.md', 'CLAUDE.md'] });
  assert.equal(cliReads('claude', claudeOnly), true);
  assert.equal(cliReads('codex', claudeOnly), false, 'codex does not read CLAUDE.md');
  assert.equal(cliReads('opencode', claudeOnly), true);
  assert.equal(cliReads('codex', both), true, 'one of its names is enough');
  assert.equal(cliReads('claude', doc({ names: ['AGENTS.md'] })), false);
  assert.equal(cliReadsText('codex'), 'AGENTS.md');
  assert.equal(cliReadsText('opencode'), 'AGENTS.md, else CLAUDE.md');
  // the level in short: sake has only CLAUDE.md and one skill; started with codex that must not read "instructions"
  const sake = level({ kind: 'agent', instructions: [claudeOnly], skills: [skill('/s/taste')] });
  assert.equal(levelSummary(sake), 'instructions · 1 skill');
  assert.equal(levelSummary(sake, 'claude'), 'instructions · 1 skill');
  assert.equal(levelSummary(sake, 'codex'), 'instructions not read by codex · 1 skill');
  assert.equal(levelSummary(level({ kind: 'global', cli: 'codex', instructions: [doc({ names: ['AGENTS.md'] })] }), 'claude'), 'instructions', 'a global level is not judged');
  assert.equal(levelSummary(level({ instructions: [doc({})], brokenLinks: [{ name: 'CLAUDE.md', target: 'MISSING.md' }] })), 'instructions · broken link');
  assert.equal(levelSummary(level({ brokenLinks: [{ name: 'A.md', target: 'x' }, { name: 'B.md', target: 'y' }] })), '2 broken links');
});

test('a level in a few words', () => {
  assert.equal(levelSummary(level({})), 'nothing');
  assert.equal(levelSummary(level({ instructions: [doc({})], skills: [skill('/s/a'), skill('/s/b')], kb: { id: 'k', dir: '/kb', display: '~/kb', docs: 3 } })), 'instructions · 2 skills · kb');
  assert.equal(levelSummary(level({ skills: [skill('/s/a')] })), '1 skill');
});

test('a peek at a text: its first lines, and how many are left', () => {
  assert.deepEqual(firstLines('a\nb\nc\n\n', 5), { lines: ['a', 'b', 'c'], more: 0 }, 'trailing blank lines do not count');
  assert.deepEqual(firstLines('a\nb\nc\nd', 2), { lines: ['a', 'b'], more: 2 });
  assert.deepEqual(firstLines('', 3), { lines: [''], more: 0 });
});

test('which global level an agent kind reads', () => {
  assert.equal(cliOfKind('claude'), 'claude');
  assert.equal(cliOfKind('opencode'), 'opencode');
  assert.equal(cliOfKind('shell'), null);
  assert.equal(cliOfKind('custom'), null);
});

// ---- instruction documents ----

test('AGENTS.md with CLAUDE.md linked to it: the real name plain, the link marked', () => {
  const shown = docNames(doc({ names: ['AGENTS.md', 'CLAUDE.md'] }), '/home/kai/agents');
  assert.deepEqual(shown.names, [
    { name: 'AGENTS.md', path: '/home/kai/agents/AGENTS.md', link: false },
    { name: 'CLAUDE.md', path: '/home/kai/agents/CLAUDE.md', link: true },
  ]);
  assert.equal(shown.elsewhere, null);
});

test('a single real file has one plain name', () => {
  const shown = docNames(doc({ path: '/home/kai/agents/team/sake/CLAUDE.md', display: '~/agents/team/sake/CLAUDE.md', names: ['CLAUDE.md'] }), '/home/kai/agents/team/sake');
  assert.deepEqual(shown.names, [{ name: 'CLAUDE.md', path: '/home/kai/agents/team/sake/CLAUDE.md', link: false }]);
  assert.equal(shown.elsewhere, null);
});

test('names that lead to a file in another folder are all links, and say where to', () => {
  const shown = docNames(doc({ path: '/home/kai/shared/RULES.md', display: '~/shared/RULES.md', names: ['AGENTS.md', 'CLAUDE.md'], editable: false }), '/home/kai/agents/neon');
  assert.deepEqual(shown.names.map((n) => [n.name, n.link]), [['AGENTS.md', true], ['CLAUDE.md', true]]);
  assert.equal(shown.names[0]!.path, '/home/kai/agents/neon/AGENTS.md', 'the editor is still opened through the name in this folder');
  assert.equal(shown.elsewhere, '~/shared/RULES.md');
});

test('a new agent mirrors the root: same real name, same links — as far as the names still count', () => {
  const names = ['AGENTS.md', 'CLAUDE.md'];
  assert.deepEqual(rootHabit(names, { names: ['AGENTS.md', 'CLAUDE.md'] }), { real: 'AGENTS.md', links: ['CLAUDE.md'] });
  assert.deepEqual(rootHabit(names, { names: ['CLAUDE.md'] }), { real: 'CLAUDE.md', links: [] });
  assert.deepEqual(rootHabit(names, undefined), { real: 'AGENTS.md', links: [] }, 'a root without instructions: the preferred name alone');
  assert.deepEqual(rootHabit(['CLAUDE.md'], { names: ['AGENTS.md', 'CLAUDE.md'] }), { real: 'CLAUDE.md', links: [] }, 'a name no longer in the settings is not created');
});

// ---- skills ----

test('the skill a file belongs to is found anywhere in the cascade', () => {
  const review = skill('/home/kai/agents/skills/review', { files: ['notes.md'] });
  const market = skill('/home/kai/agents/neon/skills/market');
  const levels = [level({ kind: 'agent', dir: '/home/kai/agents/neon', skills: [market] }), level({ skills: [review] })];
  assert.equal(skillOfFile(levels, '/home/kai/agents/skills/review/notes.md'), review);
  assert.equal(skillOfFile(levels, '/home/kai/agents/neon/skills/market/SKILL.md'), market);
  assert.equal(skillOfFile(levels, '/home/kai/agents/AGENTS.md'), null);
  assert.equal(skillOfFile(levels, '/home/kai/agents/skills/review'), null, 'the folder itself is not a file of the skill');
  assert.equal(skillOfFile(levels, '/home/kai/agents/skills/review-old/SKILL.md'), null);
});

// ---- names ----

test('names the person types', () => {
  assert.equal(isValidSkillName('code-review_2'), true);
  assert.equal(isValidSkillName('code review'), false);
  assert.equal(isValidSkillName('../x'), false);
  assert.equal(isValidFileName('notes.md'), true);
  assert.equal(isValidFileName('.hidden'), false);
  assert.equal(isValidFileName('noext'), false);
  assert.equal(isValidFileName('a/b.md'), false);
  assert.equal(relPathProblem('neon'), null);
  assert.equal(relPathProblem('team/neon-2.0_x'), null);
  assert.match(relPathProblem('team//neon') ?? '', /slashes/);
  assert.match(relPathProblem('.hidden') ?? '', /dot/);
  assert.match(relPathProblem('team/../x') ?? '', /dot/);
  assert.match(relPathProblem('my agent') ?? '', /Letters/);
});

test('formatBytes', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(20 * 1024), '20 KB');
  assert.equal(formatBytes(2_200_000), '2.1 MB');
});

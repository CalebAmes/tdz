import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { McpServer } from '../../../shared/api.ts';
import { activeCount, groupMcp, mcpBadge, transportTag, UNREADABLE } from './mcp.ts';

function server(over: Partial<McpServer>): McpServer {
  return {
    name: 'github',
    cli: 'claude',
    transport: 'stdio',
    summary: 'npx -y @modelcontextprotocol/server-github',
    secretNames: ['GITHUB_TOKEN'],
    scope: 'project',
    source: '/home/kai/agents/.mcp.json',
    sourceDisplay: '~/agents/.mcp.json',
    enabled: true,
    ...over,
  };
}

const LIST: McpServer[] = [
  server({ name: 'github', scope: 'local', source: '/home/kai/.claude.json', sourceDisplay: '~/.claude.json' }),
  server({ name: 'github' }),
  server({ name: 'files', enabled: false }),
  server({ name: UNREADABLE, summary: 'not valid JSON', enabled: false, scope: 'user', source: '/home/kai/.claude.json', sourceDisplay: '~/.claude.json' }),
  server({ name: 'docs', cli: 'codex', transport: 'http', summary: 'https://mcp.example.com/docs', scope: 'user', secretNames: ['Authorization'] }),
];

test("the agent's own CLI comes first, the others only when they have something", () => {
  const groups = groupMcp(LIST, 'codex');
  assert.deepEqual(
    groups.map((g) => [g.cli, g.own]),
    [
      ['codex', true],
      ['claude', false],
    ],
  );
  // opencode has nothing and is not this agent's CLI: not listed
  assert.equal(groups.some((g) => g.cli === 'opencode'), false);
});

test('the own CLI is listed even when it is given nothing', () => {
  const groups = groupMcp(LIST, 'opencode');
  assert.deepEqual(
    groups.map((g) => g.cli),
    ['opencode', 'claude', 'codex'],
  );
  assert.deepEqual(groups[0]?.servers, []);
});

test('with no CLI known, every CLI that has something, in the usual order', () => {
  assert.deepEqual(
    groupMcp(LIST, null).map((g) => [g.cli, g.own]),
    [
      ['claude', false],
      ['codex', false],
    ],
  );
  assert.deepEqual(groupMcp([], null), []);
  assert.deepEqual(groupMcp([], 'claude').map((g) => g.cli), ['claude']);
});

test('a later entry with the same name in one CLI is overridden; the same name in another CLI is not', () => {
  const list = [...LIST, server({ name: 'github', cli: 'opencode' })];
  const [claude, , opencode] = groupMcp(list, 'claude');
  assert.deepEqual(
    claude?.servers.map((e) => [e.server.name, e.server.scope, e.overridden]),
    [
      ['github', 'local', false],
      ['github', 'project', true],
      ['files', 'project', false],
    ],
  );
  assert.deepEqual(opencode?.servers.map((e) => e.overridden), [false]);
});

test('unreadable files are problems of their CLI, not servers', () => {
  const [claude] = groupMcp(LIST, 'claude');
  assert.equal(claude?.servers.some((e) => e.server.name === UNREADABLE), false);
  assert.deepEqual(claude?.problems.map((p) => [p.sourceDisplay, p.summary]), [['~/.claude.json', 'not valid JSON']]);
  // a CLI with nothing but an unreadable file is still listed: the person should know
  assert.deepEqual(groupMcp([server({ name: UNREADABLE, cli: 'codex', enabled: false })], 'claude').map((g) => g.cli), ['claude', 'codex']);
});

test('what a session really gets: enabled and not overridden', () => {
  const [claude] = groupMcp(LIST, 'claude');
  assert.equal(claude && activeCount(claude), 1);
});

test('small words', () => {
  assert.deepEqual([transportTag('stdio'), transportTag('http'), transportTag('sse'), transportTag('unknown')], ['STDIO', 'HTTP', 'SSE', '?']);
  assert.deepEqual([mcpBadge(0), mcpBadge(1), mcpBadge(12)], [null, '1 MCP', '12 MCP']);
});

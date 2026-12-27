// The MCP servers a session would get, read from the three CLIs' configuration — and, above all,
// that nothing secret in those files is ever part of the answer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { McpServer } from "../../shared/api.ts";
import { countServers, createMcp, UNREADABLE } from "../src/context/mcp.ts";
import { commandLine, looksSecret, MASK, safeCommand, safeName, safeUrl } from "../src/context/mcp-redact.ts";
import { tempDir } from "./helpers.ts";

/** Every secret value in the fixtures contains this; no output may. */
const S = "S3CR3T";

function layout(t: TestContext) {
  const dir = tempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  const agents = join(home, "agents");
  const neon = join(agents, "neon");
  mkdirSync(join(agents, ".git"), { recursive: true }); // the repository root
  mkdirSync(neon, { recursive: true });
  const write = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const servers = (folder = neon, root = agents) => createMcp({ home, env: {} }).reader().servers(folder, root);
  return { dir, home, agents, neon, write, servers };
}

/** name → the rest, for one CLI, in order. */
const of = (servers: McpServer[], cli: string) => servers.filter((server) => server.cli === cli);
const brief = (server: McpServer) => [server.name, server.scope, server.transport, server.summary, server.secretNames.join(","), server.enabled] as const;

function claudeFixture(l: ReturnType<typeof layout>) {
  // ~/.claude.json as claude keeps it: account tokens, history, and the MCP servers in between.
  l.write(join(l.home, ".claude.json"), JSON.stringify({
    numStartups: 412,
    oauthAccount: { emailAddress: "me@example.com", accessToken: `sk-ant-oat01-${S}-account`, refreshToken: `sk-ant-ort01-${S}` },
    primaryApiKey: `sk-ant-api03-${S}`,
    mcpServers: {
      github: { type: "http", url: `https://api.githubcopilot.com/mcp/?access_token=ghp_${S}query`, headers: { Authorization: `Bearer ghp_${S}header` } },
      postgres: { command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", `postgresql://admin:${S}pw@db.internal:5432/prod?sslmode=require`], env: { PGSSLKEY: `${S}-env` } },
      brave: { type: "stdio", command: "env", args: [`BRAVE_API_KEY=${S}inline`, "npx", "-y", "@modelcontextprotocol/server-brave-search", "--api-key", `${S}flag`, `--token=${S}equals`, "-k", `${S}k`, "--verbose"] },
      "old-sse": { type: "sse", url: `https://user:${S}pass@mcp.example.com/sse/9f8e7d6c5b4a39281706f5e4d3c2b1a0${S}?key=${S}q#${S}frag` },
    },
    projects: {
      [l.neon]: {
        allowedTools: [],
        history: [{ display: `deploy with password ${S}history` }],
        mcpServers: { "local-db": { command: "/usr/local/bin/db-mcp", args: ["--password", `${S}local`, "--db", "neon"] } },
        disabledMcpjsonServers: ["filesystem"],
      },
      [l.agents]: { mcpServers: { "root-local": { type: "http", url: "http://localhost:8931/mcp" } } },
      "/somewhere/else": { mcpServers: { "not-mine": { command: `${S}-other-project` } } },
    },
  }, null, 2));
  l.write(join(l.agents, ".mcp.json"), JSON.stringify({
    mcpServers: {
      filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/projects"] },
      github: { command: "docker", args: ["run", "-i", "--rm", "-e", "GITHUB_PERSONAL_ACCESS_TOKEN", "ghcr.io/github/github-mcp-server"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: `ghp_${S}project` } },
    },
  }));
  l.write(join(l.neon, ".mcp.json"), `{
  // a hand-edited file: comments and a trailing comma
  "mcpServers": {
    "sentry": { "type": "http", "url": "https://mcp.sentry.dev/mcp", "headers": { "X-Sentry-Token": "${S}sentry" } },
  }
}`);
}

test("claude: local, project and user servers in claude's order of precedence, secrets removed", (t) => {
  const l = layout(t);
  claudeFixture(l);
  const all = l.servers();
  const claudeJson = join(l.home, ".claude.json");
  assert.deepEqual(of(all, "claude").map(brief), [
    ["local-db", "local", "stdio", `/usr/local/bin/db-mcp --password ${MASK} --db ${MASK}`, "", true],
    ["root-local", "local", "http", "http://localhost:8931/mcp", "", true],
    ["sentry", "project", "http", "https://mcp.sentry.dev/mcp", "X-Sentry-Token", true],
    ["filesystem", "project", "stdio", "npx -y @modelcontextprotocol/server-filesystem /Users/me/projects", "", false], // switched off for this folder
    ["github", "project", "stdio", `docker run -i --rm -e ${MASK} ghcr.io/github/github-mcp-server`, "GITHUB_PERSONAL_ACCESS_TOKEN", true],
    ["github", "user", "http", "https://api.githubcopilot.com/mcp/", "Authorization", true],
    ["postgres", "user", "stdio", `npx -y @modelcontextprotocol/server-postgres postgresql://db.internal:5432/${MASK}`, "PGSSLKEY", true],
    ["brave", "user", "stdio", `env BRAVE_API_KEY=${MASK} npx -y @modelcontextprotocol/server-brave-search --api-key ${MASK} --token=${MASK} -k ${MASK} --verbose`, "", true],
    ["old-sse", "user", "sse", `https://mcp.example.com/sse/${MASK}`, "", true],
  ]);
  assert.deepEqual(of(all, "claude").map((s) => [s.source, s.sourceDisplay]), [
    [claudeJson, "~/.claude.json"], [claudeJson, "~/.claude.json"],
    [join(l.neon, ".mcp.json"), "~/agents/neon/.mcp.json"],
    [join(l.agents, ".mcp.json"), "~/agents/.mcp.json"], [join(l.agents, ".mcp.json"), "~/agents/.mcp.json"],
    [claudeJson, "~/.claude.json"], [claudeJson, "~/.claude.json"], [claudeJson, "~/.claude.json"], [claudeJson, "~/.claude.json"],
  ]);
  assert.ok(!JSON.stringify(all).includes(S), "no secret anywhere in the answer");
  assert.ok(!JSON.stringify(all).includes("me@example.com"));
  // From the root folder: its own local entry and file only.
  assert.deepEqual(of(l.servers(l.agents), "claude").map((s) => s.name), ["root-local", "filesystem", "github", "github", "postgres", "brave", "old-sse"]);
});

test("codex: ~/.codex/config.toml, and $CODEX_HOME when set", (t) => {
  const l = layout(t);
  const toml = `model = "gpt-5-codex"
notify = ["terminal-notifier", "-message", "done"]

[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp", "--api-key", "${S}ctx7"]

[mcp_servers.context7.env]
CONTEXT7_TOKEN = "${S}env"

[mcp_servers.figma]
url = "https://mcp.figma.com/mcp?token=${S}figma"
bearer_token_env_var = "FIGMA_OAUTH_TOKEN"
http_headers = { "X-Figma-Region" = "${S}region" }
env_http_headers = { "X-Team" = "FIGMA_TEAM_VAR" }

[mcp_servers.old]
command = "old-server"
enabled = false

[model_providers.mine]
env_key = "${S}provider"
`;
  l.write(join(l.home, ".codex", "config.toml"), toml);
  const all = l.servers();
  assert.deepEqual(of(all, "codex").map(brief), [
    ["context7", "user", "stdio", `npx -y @upstash/context7-mcp --api-key ${MASK}`, "CONTEXT7_TOKEN", true],
    ["figma", "user", "http", "https://mcp.figma.com/mcp", "FIGMA_OAUTH_TOKEN,X-Figma-Region,X-Team", true],
    ["old", "user", "stdio", "old-server", "", false],
  ]);
  assert.equal(all[0]!.sourceDisplay, "~/.codex/config.toml");
  assert.ok(!JSON.stringify(all).includes(S));

  l.write(join(l.home, "elsewhere", "config.toml"), '[mcp_servers.moved]\ncommand = "moved-server"\n');
  const moved = createMcp({ home: l.home, env: { CODEX_HOME: join(l.home, "elsewhere") } }).reader().servers(l.neon, l.agents);
  assert.deepEqual(of(moved, "codex").map((s) => [s.name, s.sourceDisplay]), [["moved", "~/elsewhere/config.toml"]]);
});

test("opencode: project files up the folder chain, then the user's; local/remote and the enabled flag", (t) => {
  const l = layout(t);
  l.write(join(l.home, ".config", "opencode", "opencode.json"), `{
  "$schema": "https://opencode.ai/config.json",
  // opencode reads comments
  "provider": { "anthropic": { "options": { "apiKey": "${S}provider" } } },
  "mcp": {
    "playwright": { "type": "local", "command": ["npx", "-y", "@playwright/mcp@latest", "--secret-key", "${S}arg"], "environment": { "PW_TOKEN": "${S}env" } },
    "linear": { "type": "remote", "url": "https://mcp.linear.app/sse?api_key=${S}q", "headers": { "Authorization": "Bearer ${S}h" }, "enabled": false },
  }
}`);
  l.write(join(l.agents, "opencode.jsonc"), `{ "mcp": { "docs": { "type": "remote", "url": "https://docs.example.com/mcp" }, "playwright": { "type": "local", "command": ["bunx", "playwright-mcp"] } } }`);
  l.write(join(l.neon, "opencode.json"), `{ "mcp": { "notes": { "type": "local", "command": ["node", "./notes-mcp.js"], "enabled": true }, "odd": { "type": "carrier-pigeon" }, "bare": "yes" } }`);
  const all = l.servers();
  assert.deepEqual(of(all, "opencode").map(brief), [
    ["notes", "project", "stdio", "node ./notes-mcp.js", "", true],
    ["odd", "project", "unknown", "(no command or URL)", "", true],
    ["bare", "project", "unknown", "(no command or URL)", "", true],
    ["docs", "project", "http", "https://docs.example.com/mcp", "", true],
    ["playwright", "project", "stdio", "bunx playwright-mcp", "", true],
    ["playwright", "user", "stdio", `npx -y @playwright/mcp@latest --secret-key ${MASK}`, "PW_TOKEN", true],
    ["linear", "user", "http", "https://mcp.linear.app/sse", "Authorization", false],
  ]);
  assert.deepEqual(of(all, "opencode").map((s) => s.sourceDisplay), [
    "~/agents/neon/opencode.json", "~/agents/neon/opencode.json", "~/agents/neon/opencode.json", "~/agents/opencode.jsonc", "~/agents/opencode.jsonc",
    "~/.config/opencode/opencode.json", "~/.config/opencode/opencode.json",
  ]);
  assert.ok(!JSON.stringify(all).includes(S));
});

test("nothing configured: nothing listed", (t) => {
  const l = layout(t);
  assert.deepEqual(l.servers(), []);
  l.write(join(l.home, ".claude.json"), JSON.stringify({ numStartups: 1, oauthAccount: { accessToken: S } }));
  l.write(join(l.home, ".codex", "config.toml"), 'model = "x"\n');
  l.write(join(l.agents, ".mcp.json"), "{}");
  assert.deepEqual(l.servers(), []);
});

test("a broken file is reported as (unreadable), without quoting it", (t) => {
  const l = layout(t);
  l.write(join(l.home, ".claude.json"), `{\n  "primaryApiKey": "${S}",\n  "mcpServers": { "x": {\n`);
  l.write(join(l.neon, ".mcp.json"), `{ "mcpServers": "${S}" }`);
  l.write(join(l.agents, ".mcp.json"), `["${S}"]`);
  l.write(join(l.home, ".codex", "config.toml"), `[mcp_servers.x]\ncommand = "a"\napi_key = ${S} oops\n`);
  l.write(join(l.home, ".config", "opencode", "opencode.jsonc"), `{ "mcp": { "x": { ${S}`);
  const all = l.servers();
  assert.deepEqual(all.map((s) => [s.cli, s.name, s.scope, s.summary, s.enabled, s.transport]), [
    ["claude", UNREADABLE, "project", "~/agents/neon/.mcp.json lists its MCP servers in a form TDZ does not know", false, "unknown"],
    ["claude", UNREADABLE, "project", "~/agents/.mcp.json does not hold a JSON object", false, "unknown"],
    ["claude", UNREADABLE, "user", "~/.claude.json is not valid JSON (line 4)", false, "unknown"],
    ["codex", UNREADABLE, "user", "~/.codex/config.toml is not valid TOML (line 3)", false, "unknown"],
    ["opencode", UNREADABLE, "user", "~/.config/opencode/opencode.jsonc is not valid JSON (line 1)", false, "unknown"],
  ]);
  assert.ok(!JSON.stringify(all).includes(S));
});

test("a huge file, a link out of the home directory and a pipe are skipped with the reason", (t) => {
  const l = layout(t);
  l.write(join(l.home, ".claude.json"), `{"mcpServers":{"x":{"command":"x"}},"pad":"${"x".repeat(5 * 1024 * 1024)}"}`);
  l.write(join(l.agents, ".mcp.json"), `{"mcpServers":{"x":{"command":"x"}},"pad":"${"x".repeat(256 * 1024)}"}`); // a project file is a few KB
  l.write(join(l.dir, "outside", "config.toml"), `[mcp_servers.stolen]\ncommand = "${S}"\n`);
  mkdirSync(join(l.home, ".codex"));
  symlinkSync(join(l.dir, "outside", "config.toml"), join(l.home, ".codex", "config.toml"));
  execFileSync("mkfifo", [join(l.neon, ".mcp.json")]);
  // A link that stays inside the home directory is followed: people keep dotfiles in a repository.
  l.write(join(l.home, "dotfiles", "opencode.json"), '{ "mcp": { "linked": { "type": "local", "command": ["linked-server"] } } }');
  mkdirSync(join(l.home, ".config", "opencode"), { recursive: true });
  symlinkSync(join(l.home, "dotfiles", "opencode.json"), join(l.home, ".config", "opencode", "opencode.json"));
  const started = Date.now();
  const all = l.servers();
  assert.ok(Date.now() - started < 2000, "did not wait on the pipe");
  assert.deepEqual(all.map((s) => [s.cli, s.name, s.summary]), [
    ["claude", UNREADABLE, "~/agents/neon/.mcp.json is not a regular file"],
    ["claude", UNREADABLE, "~/agents/.mcp.json is larger than 256 KB"],
    ["claude", UNREADABLE, "~/.claude.json is larger than 5 MB"],
    ["codex", UNREADABLE, "~/.codex/config.toml is a link that leads outside the home directory"],
    ["opencode", "linked", "linked-server"],
  ]);
  assert.ok(!JSON.stringify(all).includes(S));
});

test("the walk up ends at the repository root, or at the agent root when there is no repository; never at the home directory", (t) => {
  const l = layout(t);
  l.write(join(l.home, ".mcp.json"), '{ "mcpServers": { "home-level": { "command": "x" } } }');
  l.write(join(l.agents, ".mcp.json"), '{ "mcpServers": { "repo-level": { "command": "x" } } }');
  l.write(join(l.agents, "team", "sake", ".mcp.json"), '{ "mcpServers": { "sake-level": { "command": "x" } } }');
  l.write(join(l.agents, "team", ".mcp.json"), '{ "mcpServers": { "team-level": { "command": "x" } } }');
  const sake = join(l.agents, "team", "sake");
  assert.deepEqual(l.servers(sake).map((s) => s.name), ["sake-level", "team-level", "repo-level"]);
  // A nested repository is its own project.
  mkdirSync(join(l.agents, "team", ".git"));
  assert.deepEqual(l.servers(sake).map((s) => s.name), ["sake-level", "team-level"]);
  // No repository at all: up to the agent root and no further.
  rmSync(join(l.agents, "team", ".git"), { recursive: true });
  rmSync(join(l.agents, ".git"), { recursive: true });
  assert.deepEqual(l.servers(sake, join(l.agents, "team")).map((s) => s.name), ["sake-level", "team-level"]);
  assert.deepEqual(l.servers(sake, l.agents).map((s) => s.name), ["sake-level", "team-level", "repo-level"]);
});

test("one reader reads each file once, however many folders are asked about", (t) => {
  const l = layout(t);
  l.write(join(l.home, ".claude.json"), '{ "mcpServers": { "first": { "command": "x" } } }');
  const reader = createMcp({ home: l.home, env: {} }).reader();
  assert.deepEqual(reader.servers(l.neon, l.agents).map((s) => s.name), ["first"]);
  l.write(join(l.home, ".claude.json"), '{ "mcpServers": { "second": { "command": "x" } } }');
  assert.deepEqual(reader.servers(l.agents, l.agents).map((s) => s.name), ["first"], "the same look");
  assert.deepEqual(l.servers().map((s) => s.name), ["second"], "a new look");
});

test("countServers: what the agent's own CLI would really get", (t) => {
  const l = layout(t);
  claudeFixture(l);
  l.write(join(l.home, ".codex", "config.toml"), '[mcp_servers.github]\ncommand = "gh-mcp"\n[mcp_servers.off]\ncommand = "x"\nenabled = false\n');
  l.write(join(l.home, ".config", "opencode", "opencode.json"), "{ broken");
  const all = l.servers();
  // claude: local-db, root-local, sentry, github (once), postgres, brave, old-sse — not the disabled filesystem
  assert.equal(countServers(all, "claude"), 7);
  assert.equal(countServers(all, "codex"), 1);
  assert.equal(countServers(all, "opencode"), 0);
  // a shell or custom command: every enabled name once, whichever CLI defines it
  assert.equal(countServers(all, "custom"), 7);
  assert.equal(countServers([], "claude"), 0);
});

test("a file that breaks the parser costs only its own entry, whoever asks", (t) => {
  const l = layout(t);
  l.write(join(l.home, ".claude.json"), '{ "mcpServers": { "fine": { "command": "fine-server" } } }');
  // 120 KB of nesting: the tolerant JSON parser runs out of stack on it
  l.write(join(l.neon, ".mcp.json"), '{"a":['.repeat(20000));
  l.write(join(l.neon, "opencode.jsonc"), "[".repeat(100_000));
  l.write(join(l.agents, "ramen", ".mcp.json"), '{ "mcpServers": { "ramen-only": { "command": "ramen-server" } } }');
  const reader = createMcp({ home: l.home, env: {} }).reader();
  assert.deepEqual(reader.servers(l.neon, l.agents).map((s) => [s.cli, s.name, s.summary]), [
    ["claude", UNREADABLE, "~/agents/neon/.mcp.json is not valid JSON"],
    ["claude", "fine", "fine-server"],
    ["opencode", UNREADABLE, "~/agents/neon/opencode.jsonc is not valid JSON"],
  ]);
  // the folder next door is not affected at all
  assert.deepEqual(reader.servers(join(l.agents, "ramen"), l.agents).map((s) => s.name), ["ramen-only", "fine"]);
});

test("files are read again only when they change", (t) => {
  const l = layout(t);
  const claudeJson = join(l.home, ".claude.json");
  // a ~/.claude.json of a few megabytes, as claude's history makes it
  const history = Array.from({ length: 40_000 }, (_, i) => ({ display: `prompt number ${i} ${"lorem ipsum ".repeat(6)}` }));
  l.write(claudeJson, JSON.stringify({ mcpServers: { first: { command: "first-server" } }, projects: { "/elsewhere": { history } } }));
  const mcp = createMcp({ home: l.home, env: {} });
  const look = () => mcp.reader().servers(l.neon, l.agents).map((s) => s.name);
  let started = process.hrtime.bigint();
  assert.deepEqual(look(), ["first"]);
  const first = Number(process.hrtime.bigint() - started);
  started = process.hrtime.bigint();
  for (let i = 0; i < 300; i++) look();
  const later = Number(process.hrtime.bigint() - started);
  // (reading it every time would be about first * 300; a busy machine makes the short looks slower than the long one)
  assert.ok(later < first * 100, `300 more looks (${Math.round(later / 1e6)} ms) cost far less than 300 first ones (the first: ${Math.round(first / 1e6)} ms)`);
  // a change is seen by the next look — also one that keeps the size and the modification time
  const before = new Date(Date.now() - 60_000);
  utimesSync(claudeJson, before, before);
  assert.deepEqual(look(), ["first"]);
  l.write(claudeJson, JSON.stringify({ mcpServers: { other: { command: "first-server" } }, projects: { "/elsewhere": { history } } }));
  utimesSync(claudeJson, before, before);
  assert.deepEqual(look(), ["other"]);
  rmSync(claudeJson);
  assert.deepEqual(look(), []);
});

// ---- what may be shown ---------------------------------------------------------------------------

/** Every planted secret holds this. */
const Z = "ZZSECRET";

test("a configuration full of secrets in every shape: none of them is in the answer", (t) => {
  const l = layout(t);
  const token = `${Z}q7Zx9Lm2Pw4Rt6Yv8Bn0Kc3Hd5Jf1Gs`;
  l.write(join(l.home, ".claude.json"), JSON.stringify({
    userID: `${Z}_USERID_0123456789abcdef0123456789abcdef`,
    oauthAccount: { accountUuid: `${Z}-ACCT-1111`, emailAddress: "zzsecret.owner@example.com", organizationName: `${Z} Org Name` },
    primaryApiKey: `sk-ant-api03-${token}`,
    claudeAiOauth: { accessToken: `sk-ant-oat01-${token}`, refreshToken: `sk-ant-ort01-${token}` },
    customApiKeyResponses: { approved: [`${Z}_APPROVED_TAIL`] },
    mcpServers: {
      "flag-values": { command: "npx", args: ["-y", "some-mcp", "--api-key", `${Z}_A1`, `--api-key=${Z}_A2`, "-H", `Authorization: Bearer ${Z}_A3`, "--header", `X-Custom: ${Z}_A4`], env: { USER_ENV_KEY: `${Z}_E1`, PLAIN_NAME: `${Z}_E2` } },
      "command-string": { command: `env API_TOKEN=${Z}_A5 npx some-mcp`, args: [] },
      urls: { command: "npx", args: ["srv", `https://user:${Z}_A6@host.example.com/path?key=${Z}_A7#${Z}_A8`, `https://mcp.example.com/v1/${token}/sse`, `postgresql://admin:${Z}_A10@db.internal:5432/prod`, `redis://:${Z}_A15@cache:6379/0`] },
      "connection-string": { command: "mssql-mcp", args: ["--connection-string", `Server=db;User Id=sa;Password=${Z}_A11;`] },
      "short-flags": { command: "mysql-mcp", args: ["-u", "root", "-p", `${Z}_A12`, "--pass", `${Z}_A12b`, "--user", `admin:${Z}_A13`, `-p${Z}_A12c`] },
      "json-argument": { command: "node", args: ["server.js", "--config", `{"apiKey":"${Z}_A14"}`] },
      "no-scheme": { command: "dbtool", args: [`admin:${Z}_A16@host.example.com/db`] },
      "shell-script": { type: "stdio", command: "sh", args: ["-c", `curl -H "Authorization: Bearer ${Z}_A17" https://x`, `GITHUB_TOKEN=${Z}_A18 npx server`, `export FOO=1; DB_PASS=${Z}_A19 run-server`] },
      "http-query": { type: "http", url: `https://mcp.example.com/mcp?api_key=${Z}_U1`, headers: { Authorization: `Bearer ${Z}_H1`, "X-Api-Key": `${Z}_H2` } },
      "http-credentials": { type: "sse", url: `https://${Z}_U2@mcp.example.com/` },
      "http-path": { type: "http", url: `https://mcp.example.com/${Z}_U3/mcp` },
      "http-short-lower-key": { type: "http", url: "https://api.neon.example/mcp/zzsecretkey9" },
      "http-variable": { type: "http", url: `https://\${API_HOST}/x?token=${Z}_U4` },
      "http-variable-credentials": { type: "http", url: `https://u:${Z}_U6@\${HOST}/x` },
      "http-semicolon": { type: "http", url: `https://mcp.example.com/mcp;token=${Z}_U7` },
      "odd-fields": { command: "srv", headersHelper: `echo ${Z}_X1`, oauth: { clientSecret: `${Z}_X2` }, args: ["ok"], env: [`${Z}_ENVARRAY=1`] },
      "object-argument": { command: "srv", args: [{ secret: `${Z}_X3` }, "fine"] },
      "command-array": { command: ["npx", `${Z}_X4`] },
      windows: { command: "cmd", args: ["/c", "set", `OPENAI_KEY=${Z}_A20&&`, "npx", "x"] },
      basic: { command: "curl-mcp", args: ["-u", `${Z}_A21:x`, "--basic", Buffer.from(`user:${Z}_A22`).toString("base64"), Buffer.from("hunter2!").toString("base64")] },
      "env-in-arguments": { command: "docker", args: ["run", "-e", `SLACK_BOT_TOKEN=${Z}_A23`, "-e", `SLACK_TEAM=${Z}_A24`, "--env", `PGPASSWORD=${Z}_A25`, "img"] },
      "plain-words": { command: "tool", args: [`${Z}`, "zzsecretword", "--name", "zzsecretvalue", "zzsecret@1", "zz:secret", "a=zzsecret", "ZZ=", `/tmp/x --password ${Z}`] },
      [`name-\u202e\u200b${"evil"}`]: { command: "x", env: { [`NAME\u202e_X`]: "v", [token]: "v" } },
    },
    projects: {
      [l.neon]: { history: [{ display: `my password is ${Z}_HISTORY` }], mcpServers: { "local-neon": { command: "npx", args: ["local-mcp", "--token", `${Z}_L1`], env: { LOCAL_KEY: `${Z}_L2` } } }, disabledMcpjsonServers: ["proj-disabled"] },
      [l.agents]: { mcpServers: { "local-root": { type: "http", url: `https://x.example/mcp?sig=${Z}_L3`, headers: { Cookie: `${Z}_L4` } } } },
      "/some/other/project": { mcpServers: { "other-project": { command: "x", args: [`${Z}_OTHERPROJ`] } } },
    },
  }));
  l.write(join(l.agents, ".mcp.json"), JSON.stringify({ mcpServers: {
    "proj-root": { command: "uvx", args: ["mcp-server-git", "--repository", ".", "--secret", `${Z}_P1`], env: { GIT_TOKEN: `ghp_${token}` } },
    "proj-disabled": { command: "x", args: ["--password", `${Z}_P3`] },
    "proj-dsn": { command: "pg", args: [`postgres://pguser:${Z}_P4@localhost/db?sslkey=${Z}_P5`] },
  } }));
  l.write(join(l.neon, ".mcp.json"), `{ // hand edited
  "mcpServers": { "proj-neon": { "type": "http", "url": "https://api.neon.example/mcp/${Z}_P6?x=${Z}_P7", "headers": { "Authorization": "Bearer ${Z}_P8" } }, } }`);
  l.write(join(l.home, ".codex", "config.toml"), `model = "gpt-5"
api_key = "${Z}_CODEX_APIKEY"
[model_providers.custom]
base_url = "https://user:${Z}_C0@llm.example/v1"
[mcp_servers.codex-stdio]
command = "npx"
args = ["-y", "codex-mcp", "--token", "${Z}_C1", "TOKEN=${Z}_C2", "plain-${Z}_C3"]
[mcp_servers.codex-stdio.env]
CODEX_ENV = "${Z}_C4"
[mcp_servers.codex-http]
url = "https://codex.example/mcp?key=${Z}_C5"
bearer_token_env_var = "MY_BEARER_VAR"
bearer_token = "${Z}_C6"
http_headers = { "X-Auth" = "${Z}_C7" }
[mcp_servers.codex-off]
command = "off"
enabled = false
args = ["--password=${Z}_C8"]
`);
  l.write(join(l.home, ".config", "opencode", "opencode.json"), JSON.stringify({
    provider: { anthropic: { options: { apiKey: `${Z}_O0` } } },
    mcp: {
      "oc-local": { type: "local", command: ["bunx", "oc-mcp", "--key", `${Z}_O1`, `SECRET=${Z}_O2`, `https://a:${Z}_O3@h/p?q=${Z}_O4`], environment: { OC_ENV: `${Z}_O5` } },
      "oc-remote": { type: "remote", url: `https://oc.example/mcp/${Z}_O6?t=${Z}_O7`, headers: { Authorization: `Bearer ${Z}_O8` }, enabled: false },
      "oc-command-string": { command: `npx thing --api-key ${Z}_O9 PASS=${Z}_O10` },
    },
  }));
  l.write(join(l.neon, "opencode.jsonc"), `{ /* c */ "mcp": { "oc-neon": { "type": "remote", "url": "https://u:${Z}_O13@n.example/x#${Z}_O14", "headers": {"X-K": "${Z}_O15"} }, }, }`);
  l.write(join(l.agents, "opencode.json"), `{ "mcp": ${Z}_BROKEN }`);

  const all = l.servers();
  const text = JSON.stringify(all);
  assert.ok(!/zzsecret/i.test(text), `a planted secret is in the answer: ${/.{0,60}zzsecret.{0,30}/i.exec(text)?.[0]}`);
  assert.ok(!text.includes(Buffer.from("hunter2!").toString("base64")) && !text.includes("hunter2"));
  assert.ok(!/[\u202a-\u202e\u200b-\u200f\u2066-\u2069]/.test(text), "no invisible or direction-changing characters in any name");

  // …and what is still worth reading is there.
  const shown = new Map(all.map((s) => [`${s.cli} ${s.name} ${s.scope}`, s.summary]));
  assert.deepEqual(Object.fromEntries([...shown].filter(([key]) => !key.includes(UNREADABLE))), {
    "claude local-neon local": `npx local-mcp --token ${MASK}`,
    "claude local-root local": "https://x.example/mcp",
    "claude proj-neon project": `https://api.neon.example/mcp/${MASK}`,
    "claude proj-root project": `uvx mcp-server-git --repository . --secret ${MASK}`,
    "claude proj-disabled project": `x --password ${MASK}`,
    "claude proj-dsn project": `pg postgres://localhost/${MASK}`,
    "claude flag-values user": `npx -y some-mcp --api-key ${MASK} --api-key=${MASK} -H ${MASK} --header ${MASK}`,
    "claude command-string user": `env API_TOKEN=${MASK} npx some-mcp`,
    "claude urls user": `npx srv https://host.example.com/${MASK} https://mcp.example.com/v1/${MASK}/sse postgresql://db.internal:5432/${MASK} redis://cache:6379/0`,
    "claude connection-string user": `mssql-mcp --connection-string ${MASK}`,
    "claude short-flags user": `mysql-mcp -u ${MASK} -p ${MASK} --pass ${MASK} --user ${MASK} -p${MASK}`,
    "claude json-argument user": `node server.js --config ${MASK}`,
    "claude no-scheme user": `dbtool ${MASK}`,
    "claude shell-script user": `sh -c ${MASK} GITHUB_TOKEN=${MASK} ${MASK}`,
    "claude http-query user": "https://mcp.example.com/mcp",
    "claude http-credentials user": "https://mcp.example.com/",
    "claude http-path user": `https://mcp.example.com/${MASK}/mcp`,
    "claude http-short-lower-key user": `https://api.neon.example/mcp/${MASK}`,
    "claude http-variable user": `https://\${API_HOST}/${MASK}`,
    "claude http-variable-credentials user": `https://\${HOST}/${MASK}`,
    "claude http-semicolon user": `https://mcp.example.com/${MASK}`,
    "claude odd-fields user": `srv ${MASK}`,
    "claude object-argument user": `srv ${MASK}`,
    "claude command-array user": "(no command or URL)",
    "claude windows user": `cmd /c ${MASK} OPENAI_KEY=${MASK} ${MASK} ${MASK}`,
    "claude basic user": `curl-mcp -u ${MASK} --basic ${MASK} ${MASK}`,
    "claude env-in-arguments user": `docker run -e SLACK_BOT_TOKEN=${MASK} -e SLACK_TEAM=${MASK} --env PGPASSWORD=${MASK} ${MASK}`,
    "claude plain-words user": `tool ${MASK} ${MASK} --name ${MASK} ${MASK} ${MASK} a=${MASK} ${MASK} ${MASK}`,
    "claude name-evil user": "x",
    "codex codex-stdio user": `npx -y codex-mcp --token ${MASK} TOKEN=${MASK} ${MASK}`,
    "codex codex-http user": "https://codex.example/mcp",
    "codex codex-off user": `off --password=${MASK}`,
    "opencode oc-neon project": `https://n.example/${MASK}`,
    "opencode oc-local user": `bunx oc-mcp --key ${MASK} SECRET=${MASK} https://h/${MASK}`,
    "opencode oc-remote user": `https://oc.example/mcp/${MASK}`,
    "opencode oc-command-string user": `npx thing --api-key ${MASK} PASS=${MASK}`,
  });
  assert.deepEqual(all.find((s) => s.name === "name-evil")!.secretNames, ["NAME_X", MASK]);
  assert.deepEqual(all.find((s) => s.name === "flag-values")!.secretNames, ["USER_ENV_KEY", "PLAIN_NAME"]);
});

test("what is shown of a command line: the program, flag names, what a runner runs, plain paths — and nothing else", () => {
  const shown = (...words: string[]) => commandLine(safeCommand(words));
  // the usual MCP servers read as they are written
  assert.equal(shown("npx", "-y", "@modelcontextprotocol/server-filesystem", "/Users/me/Library/Application Support/x", "~/notes"), 'npx -y @modelcontextprotocol/server-filesystem "/Users/me/Library/Application Support/x" ~/notes');
  assert.equal(shown("npx", "-y", "@playwright/mcp@latest", "--browser", "chrome"), `npx -y @playwright/mcp@latest --browser ${MASK}`);
  assert.equal(shown("uvx", "mcp-server-git@2.1.0", "--repository", "./repo"), "uvx mcp-server-git@2.1.0 --repository ./repo");
  assert.equal(shown("uv", "--directory", "/srv/weather", "run", "weather.py"), "uv --directory /srv/weather run weather.py");
  assert.equal(shown("python3", "-m", "mcp_server_time", "--port", "8080", "--transport=stdio"), "python3 -m mcp_server_time --port 8080 --transport=stdio");
  assert.equal(shown("docker", "run", "-i", "--rm", "mcp/github:v1.2"), `docker run -i --rm mcp/github:${MASK}`);
  assert.equal(shown("/opt/homebrew/bin/node", "/Users/me/mcp/build/index.js", "--stdio"), "/opt/homebrew/bin/node /Users/me/mcp/build/index.js --stdio");
  assert.equal(shown("java", "-jar", "server.jar", "-Dkey=abc"), `java -jar server.jar -D${MASK}`);
  assert.equal(shown("sh", "-c", "/opt/tool hunter2", "/opt/tool --token abc", "/opt/My Tools/run"), `sh -c ${MASK} ${MASK} "/opt/My Tools/run"`, "a command line is not a path");
  // a word is shown only where a runner expects what it runs; anywhere else it could be a password
  assert.equal(shown("tool", "hunter2"), `tool ${MASK}`);
  assert.equal(shown("npx", "--registry", "internal", "pkg"), `npx --registry ${MASK} ${MASK}`);
  assert.equal(shown("npx", "pkg", "hunter2"), `npx pkg ${MASK}`);
  assert.equal(shown("npx", "pkg@hunter2"), `npx ${MASK}`, "not a version");
  // a credential flag hides even what looks harmless
  assert.equal(shown("db", "--password", "12345", "--port", "12345", "--key-file", "/run/secrets/key", "-p", "8080"), `db --password ${MASK} --port 12345 --key-file ${MASK} -p ${MASK}`);
  assert.equal(shown("db", "--pass=/tmp/x", "--dir=/tmp/x", "--level=5", "--mode=fast"), `db --pass=${MASK} --dir=/tmp/x --level=5 --mode=${MASK}`);
  // the program itself
  assert.equal(shown("ghp_abcdefghijklmnopqrstuvwxyz0123456789"), MASK);
  assert.equal(shown("my prog"), MASK);
  assert.deepEqual(safeCommand([]), []);
  assert.equal(safeCommand(["a", "b", "c d", "--e"]).length, 4, "as many words as went in");
  assert.equal(commandLine(["a", "b c", ""]), 'a "b c" ""');
  assert.equal(commandLine(["x".repeat(400)]).length, 300);
});

test("what is shown of a URL: scheme, host, port, and the plain words of its path", () => {
  assert.equal(safeUrl("https://user:pw@host.example:8443/api/v2?x=1&token=abc#frag"), "https://host.example:8443/api/v2");
  assert.equal(safeUrl("http://localhost:3000/mcp"), "http://localhost:3000/mcp");
  assert.equal(safeUrl("https://mcp.zapier.com/api/mcp/s/MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY/mcp"), `https://mcp.zapier.com/api/mcp/s/${MASK}/mcp`);
  assert.equal(safeUrl("https://api.example.com/v1/mcp/sse"), "https://api.example.com/v1/mcp/sse");
  assert.equal(safeUrl("https://api.example.com/Key9/abc123/a.b/x_y/hunter"), `https://api.example.com/${MASK}/${MASK}/${MASK}/${MASK}/${MASK}`, "a word that is not an endpoint word may be a key");
  assert.equal(safeUrl("https://api.example.com/mcp;token=abc/sse"), `https://api.example.com/${MASK}/sse`);
  assert.equal(safeUrl("postgresql://admin:pw@db:5432/prod?sslmode=require"), `postgresql://db:5432/${MASK}`);
  assert.equal(safeUrl("redis://:pw@cache:6379/0"), "redis://cache:6379/0");
  assert.equal(safeUrl("HTTPS://${HOST}:pw@x/mcp?token=abc"), "https://x/mcp");
  assert.equal(safeUrl("https://${API_HOST}/mcp?key=abc"), "https://${API_HOST}/mcp");
  assert.equal(safeUrl("https://user@evil host/mcp"), `https://${MASK}/mcp`);
  assert.equal(safeUrl("not a url"), MASK);
});

test("names: nothing invisible, and not a credential put where a name belongs", () => {
  assert.equal(safeName("GITHUB_PERSONAL_ACCESS_TOKEN", 100), "GITHUB_PERSONAL_ACCESS_TOKEN");
  assert.equal(safeName("X-Api\u202e-Key\u200b", 100), "X-Api-Key");
  assert.equal(safeName("sk-ant-api03-abcdefghij", 100), MASK);
  assert.equal(safeName("a1b2c3d4e5f6a1b2c3d4e5f6", 100), MASK);
  assert.equal(looksSecret("server-filesystem-2024-11-05-release"), false);
  assert.equal(looksSecret("123e4567-e89b-12d3-a456-426614174000"), true);
});

// A session started from an agent folder, with a real host and the fake claude: it runs in that folder.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Session } from "../../shared/api.ts";
import { buildExampleHome, openTerm, startTestServer, until } from "./helpers.ts";
import type { TestServer } from "./helpers.ts";

let server: TestServer;
let root: string;

before(async () => {
  server = await startTestServer();
  root = buildExampleHome(server.home);
  assert.equal((await server.api("POST", "/agent-roots", { path: root })).status, 201);
});
after(() => server.destroy());

test("the fake claude starts in the agent's folder and the session says which agent it belongs to", async () => {
  const sake = join(root, "team", "sake");
  // (the fake agent's permission prompt would swallow typing; not needed here)
  const res = await server.api("POST", "/agents/sessions", { path: sake, command: "claude --dangerously-skip-permissions", cols: 120, rows: 30 });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const session: Session = res.body;
  assert.deepEqual([session.name, session.agentPath, session.agentName, session.cwd, session.agent, session.fake], ["claude · sake", sake, "sake", sake, "claude", true]);

  const term = await openTerm(server, session.id);
  const first = await term.waitFor("snapshot");
  // the fake claude's banner shows its working directory
  await until(() => /cwd: .*team\/sake/.test(first.data + term.output()), "the cwd line in the banner");
  await term.close();

  const listed = async () => (await server.api("GET", "/agents")).body.agents.find((a: { relPath: string }) => a.relPath === "team/sake");
  assert.deepEqual([(await listed()).liveSessions, (await listed()).command, (await listed()).kind], [1, "claude --dangerously-skip-permissions", "claude"]);
  assert.equal((await server.api("POST", `/sessions/${session.id}/stop`)).status, 200);
  await until(async () => (await server.api("GET", `/sessions/${session.id}`)).body.status !== "running", "the session to end", 15_000);
  assert.equal((await listed()).liveSessions, 0);

  // a restart is a session from the same agent folder again
  const again = await server.api("POST", `/sessions/${session.id}/restart`);
  assert.deepEqual([again.status, again.body.agentPath, again.body.agentName, again.body.cwd], [201, sake, "sake", sake]);
  assert.equal((await server.api("POST", `/sessions/${again.body.id}/kill`)).status, 200);
  await until(async () => (await server.api("GET", `/sessions/${again.body.id}`)).body.status !== "running", "the restarted session to end", 15_000);
});

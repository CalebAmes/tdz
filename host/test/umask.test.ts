// The command runs with the person's umask; what the host writes stays private whatever the umask is.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { launchHost, readState } from "../src/client.ts";
import { hostEnv, userUmask } from "../src/user-umask.ts";
import { Sandbox, waitFor } from "../test-support/harness.ts";

const mode = (path: string) => statSync(path).mode & 0o777;

/** Launches with the launcher itself running under `own` (as the server does under 077), handing `forCommand` on for the command. */
async function launchUnder(own: number, forCommand: number | undefined, sandbox: Sandbox, name: string, script: string) {
  const work = join(sandbox.root, `${name}-work`);
  mkdirSync(work);
  const meta = sandbox.meta(name, { file: "/bin/sh", args: ["-c", script], cwd: work });
  const before = process.umask(own);
  try {
    await launchHost(sandbox.sessionDir(name), meta, { userUmask: forCommand });
  } finally {
    process.umask(before);
  }
  return { dir: sandbox.sessionDir(name), work, meta };
}

test("the command gets the umask it is handed — its files are the person's — while the host's own files stay private", async (t) => {
  const sandbox = new Sandbox(t);
  const { dir, work, meta } = await launchUnder(0o077, 0o022, sandbox, "s", "umask > umask.txt; touch made.txt; mkdir made.d; echo done; sleep 60");
  await waitFor("the command's files", () => readdirSync(work).length === 3);
  assert.equal(readFileSync(join(work, "umask.txt"), "utf8").trim(), "0022");
  assert.deepEqual([mode(join(work, "made.txt")), mode(join(work, "made.d"))], [0o644, 0o755]);

  // everything in the session's directory is for this account only — the socket included
  await waitFor("state.json", () => readState(dir));
  assert.equal(mode(dir), 0o700);
  const files = readdirSync(dir).sort();
  for (const name of ["meta.json", "state.json", "output.log", "host.log"]) assert.ok(files.includes(name), name);
  for (const name of files) assert.equal(mode(join(dir, name)) & 0o077, 0, `${name} is ${mode(join(dir, name)).toString(8)}`);
  assert.equal(mode(meta.socketPath), 0o600);
});

test("the files written when the command ends are private too; another umask is passed on as it is", async (t) => {
  const sandbox = new Sandbox(t);
  const { dir, work } = await launchUnder(0o077, 0o027, sandbox, "s", "umask > umask.txt; touch made.txt");
  await waitFor("the exit", () => readState(dir)?.status === "exited");
  assert.equal(readFileSync(join(work, "umask.txt"), "utf8").trim(), "0027");
  assert.equal(mode(join(work, "made.txt")), 0o640);
  for (const name of ["state.json", "final.json", "output.log"]) assert.equal(mode(join(dir, name)), 0o600, name);
});

test("without a umask handed on, the command has the launcher's own", async (t) => {
  const sandbox = new Sandbox(t);
  const { dir, work } = await launchUnder(0o077, undefined, sandbox, "s", "umask > umask.txt");
  await waitFor("the exit", () => readState(dir)?.status === "exited");
  assert.equal(readFileSync(join(work, "umask.txt"), "utf8").trim(), "0077");
});

test("the umask travels in the host's environment as the shell prints it; a stale or broken value never applies", () => {
  assert.equal(hostEnv({ PATH: "/bin" }, 0o22).TDZ_USER_UMASK, "022");
  assert.equal(hostEnv({}, 0).TDZ_USER_UMASK, "000");
  assert.deepEqual(hostEnv({ PATH: "/bin", TDZ_USER_UMASK: "002" }, undefined), { PATH: "/bin" });
  assert.deepEqual(["022", "0027", "0", "777"].map((text) => userUmask({ TDZ_USER_UMASK: text })), [0o22, 0o27, 0, 0o777]);
  for (const text of ["", "22 ", "089", "u=rwx", "-1", "12345"]) assert.equal(userUmask({ TDZ_USER_UMASK: text }), null, text);
  assert.equal(userUmask({}), null);
});

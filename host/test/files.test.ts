// What the server reads from a session directory can be replaced by the session's own command:
// reading must never wait, and never take something that is not a plain file for one.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launchHost, readFinalSnapshot, readState } from "../src/client.ts";
import { readJsonObject, writeJsonAtomic } from "../src/files.ts";
import { Sandbox, waitFor } from "../test-support/harness.ts";

test("state.json and final.json: a pipe, a folder, a link to a device or garbage in their place read as missing — at once", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tdz-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeJsonAtomic(join(dir, "state.json"), { status: "running", hostPid: 1 });
  assert.equal(readState(dir)?.status, "running");
  assert.equal(readFinalSnapshot(dir), null);

  const started = Date.now();
  rmSync(join(dir, "state.json"));
  execFileSync("mkfifo", [join(dir, "state.json")]); // a plain read would wait here until somebody writes
  execFileSync("mkfifo", [join(dir, "final.json")]);
  assert.equal(readState(dir), null);
  assert.equal(readFinalSnapshot(dir), null);
  rmSync(join(dir, "state.json"));
  mkdirSync(join(dir, "state.json"));
  assert.equal(readState(dir), null);
  rmSync(join(dir, "final.json"));
  symlinkSync("/dev/zero", join(dir, "final.json")); // endless, if read as a file
  assert.equal(readFinalSnapshot(dir), null);
  assert.ok(Date.now() - started < 2000, "nothing waited");

  writeFileSync(join(dir, "x.json"), '["not", "an", "object"]');
  assert.equal(readJsonObject(join(dir, "x.json")), null);
  writeFileSync(join(dir, "x.json"), '{"half":');
  assert.equal(readJsonObject(join(dir, "x.json")), null);
  assert.equal(readJsonObject(join(dir, "missing.json")), null);
});

test("a new host in a directory a session has lived in: pipes planted under the launcher's file names do not make it wait", async (t) => {
  const sandbox = new Sandbox(t);
  const dir = sandbox.sessionDir("s");
  mkdirSync(dir, { mode: 0o700 });
  execFileSync("mkfifo", [join(dir, "meta.json")]);
  execFileSync("mkfifo", [join(dir, "host.log")]);
  const started = Date.now();
  const state = await launchHost(dir, sandbox.meta("s", { file: "/bin/sh", args: ["-c", "echo relaunched; sleep 60"] }));
  assert.ok(Date.now() - started < 8000);
  assert.equal(state.status, "running");
  for (const name of ["meta.json", "host.log"]) assert.deepEqual([statSync(join(dir, name)).isFile(), statSync(join(dir, name)).mode & 0o777], [true, 0o600], name);
  assert.equal((JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as { id: string }).id, "s");
  await waitFor("the command's output in the log", () => readFileSync(join(dir, "output.log"), "utf8").includes("relaunched"));
});

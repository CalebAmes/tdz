// HostMeta.chrome: rows of a wrapper around the command (tmux's status line) are on the screen but
// are not the command talking — the last line and the "screen changed" clock leave them out.

import assert from "node:assert/strict";
import { test } from "node:test";
import { launchHost, readState } from "../src/client.ts";
import { Screen } from "../src/screen.ts";
import { Sandbox, waitFor } from "../test-support/harness.ts";

/** Writes to a screen and waits until it is parsed. */
const put = (screen: Screen, text: string) => new Promise<void>((resolve) => {
  screen.write(new TextEncoder().encode(text));
  screen.whenParsed(resolve);
});
/** Moves to a row (1-based) and replaces it. */
const row = (n: number, text: string) => `\x1b[${n};1H\x1b[2K${text}`;

test("a status line at the bottom is not the last line, and its clock is not activity", async () => {
  const screen = new Screen(40, 6, () => {}, { top: 0, bottom: 1 });
  await put(screen, row(1, "agent says hello") + row(6, '[tdz-abc] 0:sh*   "host" 18:47 02-Dec-26'));
  assert.equal(screen.lastLine(), "agent says hello");
  const before = screen.fingerprint();
  await put(screen, row(6, '[tdz-abc] 0:sh*   "host" 18:48 02-Dec-26'));
  assert.equal(screen.fingerprint(), before, "the minute turning over in the status line");
  await put(screen, row(2, "and more"));
  assert.notEqual(screen.fingerprint(), before);
  assert.equal(screen.lastLine(), "and more");
  // the snapshot is the whole screen, status line included
  assert.ok(screen.snapshot().data.includes("18:48"));
  screen.dispose();
});

test("status rows at the top, two of them, or none: only the command's rows count", async () => {
  const top = new Screen(40, 6, () => {}, { top: 2, bottom: 0 });
  await put(top, row(1, "status one 18:47") + row(2, "status two"));
  assert.equal(top.lastLine(), "", "nothing from the command yet");
  const quiet = top.fingerprint();
  await put(top, row(1, "status one 18:48"));
  assert.equal(top.fingerprint(), quiet);
  await put(top, row(6, "bottom row is the command's"));
  assert.equal(top.lastLine(), "bottom row is the command's");
  top.dispose();

  const none = new Screen(40, 6, () => {});
  await put(none, row(6, "status 18:47"));
  assert.equal(none.lastLine(), "status 18:47", "without chrome every row is the command's");
  none.dispose();

  // a screen too small to hold anything but the wrapper's rows is treated as all the command's
  const tiny = new Screen(40, 2, () => {}, { top: 1, bottom: 1 });
  await put(tiny, row(2, "squeezed"));
  assert.equal(tiny.lastLine(), "squeezed");
  tiny.dispose();
});

test("a question in a wrapper's row is not the agent asking; the agent's own question above it is", async () => {
  const screen = new Screen(60, 8, () => {}, { top: 0, bottom: 1 });
  await put(screen, row(1, "all quiet") + row(8, "Continue? (y/n)"));
  assert.equal(screen.asking(), false);
  await put(screen, row(3, "Overwrite existing file? (y/N) "));
  assert.equal(screen.asking(), true);
  screen.dispose();
});

test("a host told about chrome reports the command's last line, whatever the wrapper draws below it", async (t) => {
  const sandbox = new Sandbox(t);
  const meta = { ...sandbox.meta("s", { file: "/bin/sh", args: ["-c", "printf 'the answer\\n'; printf '\\033[24;1H[status] 18:47'; sleep 60"] }), chrome: { top: 0, bottom: 1 } };
  await launchHost(sandbox.sessionDir("s"), meta);
  const state = await waitFor("the last line in the state", () => {
    const now = readState(sandbox.sessionDir("s"));
    return now?.lastLine ? now : null;
  });
  assert.equal(state.lastLine, "the answer");
});

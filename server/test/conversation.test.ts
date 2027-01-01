import assert from "node:assert/strict";
import { test } from "node:test";
import { nextConversation, parseClaudeNote } from "../src/sessions/conversation.ts";
import type { ClaudeNote, Conversation } from "../src/sessions/conversation.ts";

const A = "0b9d1f3e-1111-4222-8333-444455556666";
const B = "0b9d1f3e-1111-4222-8333-777788889999";
const fileOf = (id: string) => `/h/.claude/projects/-w/${id}.jsonl`;
const note = (event: string, id = A, more: object = {}): ClaudeNote => parseClaudeNote({ event, id, file: fileOf(id), ...more })!;
/** What is known after these hooks spoke, in this order. */
const after = (...notes: ClaudeNote[]) => notes.reduce<Conversation | null>((known, one) => nextConversation(known, one, false), null);

test("only an id in Claude's form is taken, and a file only when it is that conversation's", () => {
  for (const id of ["", "x", 5, null, `${A} `, `${A}\n`, `--${A}`, "$(reboot)", `${A}; reboot`]) assert.equal(parseClaudeNote({ event: "Stop", id }), null, String(id));
  for (const value of [null, "x", [], {}, { event: "Nope", id: A }, { id: A }]) assert.equal(parseClaudeNote(value), null);
  for (const file of [undefined, 5, "relative.jsonl", `/x/${B}.jsonl`, `/x\n/${A}.jsonl`, "/etc/passwd", `/${"x".repeat(5000)}/${A}.jsonl`]) assert.equal(parseClaudeNote({ event: "Stop", id: A, file })!.file, null, String(file));
  assert.equal(note("Stop").file, fileOf(A));
});

test("what runs in the background is named in short, plain lines", () => {
  const tasks = [{ type: "shell", what: "npm\nrun  dev" }, { type: "subagent", what: "review" }, { type: "local_agent" }, {}, null, { type: "shell", what: "y".repeat(300) }];
  assert.deepEqual(note("Stop", A, { tasks }).tasks, ["npm run dev", "subagent: review", "subagent", "a command", "a command", "y".repeat(80)]);
  assert.equal(note("Stop", A, { tasks: Array(100).fill({}) }).tasks!.length, 20);
  assert.equal(note("Stop").tasks, null, "an older Claude does not say");
});

test("the latest word counts: a prompt, /clear, a resume and a copy each say which conversation it is now", () => {
  const start = note("SessionStart", A, { source: "startup" });
  assert.deepEqual(after(start), { id: A, said: false, file: fileOf(A), working: false });
  assert.deepEqual(after(start, note("UserPromptSubmit")), { id: A, said: true, file: fileOf(A), working: true });
  assert.deepEqual(after(note("UserPromptSubmit"), start), { id: A, said: true, file: fileOf(A), working: true }, "also when the first prompt's hook was faster");
  assert.deepEqual(after(note("UserPromptSubmit"), note("Stop")), { id: A, said: true, file: fileOf(A), working: false });
  assert.deepEqual(after(note("Stop"), note("SessionStart", B, { source: "clear" })), { id: B, said: false, file: fileOf(B), working: false });
  assert.deepEqual(after(start, note("SessionStart", B, { source: "resume" })), { id: B, said: true, file: fileOf(B), working: false });
  assert.deepEqual(after(note("Stop"), note("SessionStart", B, { source: "fork" })), { id: B, said: true, file: fileOf(B), working: false });
  assert.equal(after(note("UserPromptSubmit"), note("SessionStart", A, { source: "compact" }))!.working, true);
  // a session from before SessionStart was listened to
  assert.deepEqual(after(note("Notification")), { id: A, said: true, file: fileOf(A), working: false });
  assert.equal(after(start, note("Notification"))!.said, false);
});

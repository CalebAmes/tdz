// Is the agent asking something right now? Read off the bottom of a terminal screen.
//
// Two readers share this one list of wordings: the session host, which reports it to the server
// (HostState.asking → Session.attention with source "screen"), and the browser's compose bar, which
// holds back an Enter that would confirm a dialog instead of sending a message.
//
// Only the specific wording of the three CLIs' questions is matched, plus "(y/n)" ending a line: a
// generic "numbered list with a pointer" rule also matched the agents' echo of any numbered-list
// prompt. These are heuristics; when an agent's question slips through, add its wording here and a
// captured screen to asking.fixtures.ts (tested in host/test/asking.test.ts).
//
// Imported by the host (Node) and the web app (browser): no dependencies, erasable TypeScript only.

/** How many non-empty rows are looked at, and how far above the cursor the look starts. */
export const ASKING_ROWS = 12;

export const QUESTION_PATTERNS: readonly RegExp[] = [
  /Do you want to (proceed|make this edit|create|allow|run)\b/i, // claude
  /\benter to (select|confirm)\b.*\besc to (cancel|resume|continue)\b/i, // claude: a question with choices, and "Trust this folder?"
  /^\W*(resume this conversation\?|this session belongs to another account\b|(\d\. )?resume from summary\b)/i, // claude: before it opens a conversation again
  /Would you like to (run|make|apply|allow)\b/i, // codex
  /Allow command\?/i, // codex
  /Permission required/i, // opencode
  /\bAllow (once|always)\b/i, // opencode
  /Press enter to confirm/i, // codex and others
  /(\(|\[)(y\/n|Y\/n|y\/N)(\)|\])\s*[:?]?\s*$/, // "(y/n)" at the end of a line: a prompt waiting for the answer
];

export type Screen = {
  /** The rows of the live screen (not the scrollback), plain text, top to bottom. */
  rows: readonly string[];
  /** The row the cursor is on (a pending question sits next to it). */
  cursorRow: number;
};

/**
 * True when the bottom of the live screen shows the agent asking something: the last
 * ASKING_ROWS non-empty rows from ASKING_ROWS above the cursor down. An answered question or an
 * old command line leaves that window quickly; a pending one sits at the bottom, by the cursor.
 */
export function agentIsAsking({ rows, cursorRow }: Screen): boolean {
  const window = rows
    .slice(Math.max(0, cursorRow - ASKING_ROWS))
    .filter((row) => row.trim() !== "")
    .slice(-ASKING_ROWS);
  return window.some((row) => QUESTION_PATTERNS.some((pattern) => pattern.test(row)));
}

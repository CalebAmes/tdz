// What a screen says about Claude Code's input box: is it there, is it empty, and is there any sign
// that an Enter would do something else than send a message?
//
// The box is the one thing looked for, and everything not recognized counts as "cannot tell": a wrong
// "yes" here could answer a question or buy something, a wrong "no" only leaves a message unsent.
// The wordings are Claude Code 2.1.355's (code.claude.com/docs: "Wait for a usage limit to reset", and
// the errors page for the limits' messages). Codex and opencode are not read: their prompts could not be
// checked against the real tools.
import { agentIsAsking } from "../../../shared/asking.ts";
import type { Look } from "../../../host/src/client.ts";

export type Prompt = {
  /** What is typed into the box; "" for an empty one (a suggestion shown in gray is not typed). */
  typed: string;
  /** "asking": a question or a menu is on the screen. "working": it is busy. "waiting": it waits for the reset itself and will continue. */
  busy: "asking" | "working" | "waiting" | null;
  /** What the limit's message says ("hit your session limit"), when it is among the latest things above the box. */
  limit: string | null;
  /** All there is above the box. While the agent works something changes there; under the box a status line may change at any time. */
  above: string;
};

/** The box grows with what is typed; the rows of hints under it. Anything larger is something else. */
const BOX_ROWS = 12;
const FOOTER_ROWS = 8;
/** How far above the box the limit's message may be: the lines after it are the program's own. */
const LIMIT_ROWS = 14;

/** The box's upper and lower edge: a line across the screen, in older versions with corners. It may hold a label. */
const isEdge = (row: string) => {
  const line = row.trim();
  return /^[╭╰]?─{2}.*─[╮╯]?$/u.test(line) && (line.match(/─/gu)?.length ?? 0) >= Math.max(10, line.length / 2);
};
/** The side lines of the older box, and the mark the text begins behind. */
const inner = (row: string) => row.replace(/^\s*│/u, "").replace(/│\s*$/u, "");
const MARK = /^\s?[❯>](?=\s|$)/u;

/** A row of a menu: "❯ 2. Upgrade your plan". */
const CHOICE = /^\s*│?\s*❯?\s*\d\.\s/u;
/** "Enter to confirm", "Press enter to choose". (After a long sleep Claude Code asks for Enter "to continue": a message does that as well.) */
const TAKES_ENTER = /\benter to (?!continue\b)/i;
/** (the key can be another one) */
const WORKING = /\b(esc|escape|ctrl\+\w) to interrupt\b/i;
/** Under the box while Claude Code waits for the reset by itself. */
const WAITING = /\bcontinu(ing|es) (automatically|shortly)\b/i;
const LIMIT = /\bhit your [^·|]{1,40}? limit\b/gi;

/** The box as the screen shows it now; null when it is not there, or not to be told for sure. */
export function readPrompt({ rows, solid, cursorRow }: Look): Prompt | null {
  let end = rows.length - 1;
  while (end >= 0 && rows[end]!.trim() === "") end--;
  const last = end;
  while (end >= 0 && last - end <= FOOTER_ROWS && !isEdge(rows[end]!)) end--;
  if (end < 0 || !isEdge(rows[end]!)) return null;
  let start = end - 1;
  while (start >= 0 && end - start <= BOX_ROWS && !isEdge(rows[start]!)) start--;
  if (start < 0 || end - start < 2 || !isEdge(rows[start]!) || !MARK.test(inner(rows[start + 1]!))) return null;

  const footer = rows.slice(end + 1, last + 1);
  const above = rows.slice(0, start);
  const typed = solid.slice(start + 1, end).map((row, at) => (at === 0 ? inner(row).replace(MARK, "") : inner(row)).trim()).join("\n").trim();
  const asking = agentIsAsking({ rows, cursorRow }) || agentIsAsking({ rows, cursorRow: end }) || footer.some((row) => CHOICE.test(row) || TAKES_ENTER.test(row));
  const working = [...above.slice(-FOOTER_ROWS), ...footer].some((row) => WORKING.test(row));
  // (read across the rows: a narrow terminal breaks these lines)
  const across = (all: string[]) => all.map((row) => row.trim()).filter(Boolean).join(" ");
  const said = across(above.filter((row) => row.trim() !== "").slice(-LIMIT_ROWS)).match(LIMIT)?.at(-1);
  return {
    typed,
    busy: asking ? "asking" : working ? "working" : WAITING.test(across(footer)) ? "waiting" : null,
    limit: said ?? null,
    above: above.join("\n"),
  };
}

/** Does the box hold exactly this message? (A long one is broken into rows wherever they end.) */
export const holds = (prompt: Prompt, message: string) => prompt.typed.replace(/\s+/g, "") === message.replace(/\s+/g, "");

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
  /** "asking": a question or a menu is on the screen. "working": it is busy. "waiting": it waits for the reset itself and will continue.
   *  "unclear": what stands under the box is cut off where it may say that it works. */
  busy: "asking" | "working" | "waiting" | "unclear" | null;
  /** In a narrow terminal the rows under the box are cut off, and behind that it might say that it waits for the reset by itself. */
  mayHideWait: boolean;
  /** What the limit's message says ("hit your session limit"), when it is among the latest things above the box. */
  limit: string | null;
  /** All there is above the box. While the agent works something changes there; under the box a status line may change at any time. */
  above: string;
};

/** The box grows with what is typed; the rows of hints under it. Anything larger is something else. */
const BOX_ROWS = 16;
const FOOTER_ROWS = 8;
/** How far above the box the limit's message may be: the lines after it are the program's own. */
const LIMIT_ROWS = 14;

/** The box's upper and lower edge: a line across the screen, in older versions with corners. It may hold a label, which takes much of a narrow one. */
const isEdge = (row: string) => {
  const line = row.trim();
  return /^[╭╰]?─{2}.*─[╮╯]?$/u.test(line) && (line.match(/─/gu)?.length ?? 0) >= Math.max(10, line.length / 4);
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
const WAITING = /\bcontinu(e|ing|es) (automatically|shortly)\b/i;
/** The same as a row of its own, right above the box. (When the wait is over the conversation says "Usage limit reset · Continuing automatically".) */
const WAITING_ABOVE = /^\W*continuing (shortly|automatically (at|in|when))\b/i;
const LIMIT = /\bhit your [^·|]{1,40}? limit\b/gi;

// A row under the box that is too long for the terminal ends in "…": "⏵⏵ auto mode on · 1 shell · es…". How much of its
// last item has to be left to take it for one of these; anything shorter may be another one that begins the same.
const TELLING = "esc to i".length;
const INTERRUPTS = ["esc to interrupt", "escape to interrupt"];
const WAITS = ["continuing automatically", "continuing shortly", "continues automatically", "set to continue automatically"];
const LIMIT_ROW = ["usage limit reached", "limit resets"];
/** What is left of the last item of each row that is cut off; "" when that is nothing. */
const cutItems = (footer: string[]) => footer.map((row) => row.trim()).filter((row) => row.endsWith("…")).map((row) => row.slice(0, -1).split(/·|\s{2,}/u).at(-1)!.trim().toLowerCase());
const begins = (item: string, wordings: string[]) => wordings.some((wording) => wording.startsWith(item));

// The line above the box while a turn runs: "✻ Pondering… (18s · ↓ 2.5k tokens)", at the left edge, behind one of these
// marks. A turn that is over leaves one without the dots, "✻ Worked for 2m · 1 shell still running", which may be cut off as well.
const LIVE_MARK = /^[·✢✳✶✻✽*] \S/u;
const OVER = /^\S \S+ for \d|^\S waiting for \d|^\S conversation compacted/i;
/** What the agent said before it, which a live line cannot be above of. */
const SAID = /^[⏺●] /u;
/** Is a turn running? Agents and commands in the background are not one: the box takes a message then. */
function hasLiveLine(above: string[]): boolean {
  for (let y = above.length - 1; y >= 0; y--) {
    const row = above[y]!;
    if (SAID.test(row)) return /^● [^(]*… \(\d+[hms]/u.test(row); // (the mark where nothing may move)
    if (!LIVE_MARK.test(row)) continue;
    // A long one goes on in the next rows, up to an empty one or what hangs under it (a list of tasks, a tip).
    const more = above.slice(y + 1);
    const end = more.findIndex((next) => next.trim() === "" || /^\s*⎿/u.test(next));
    const line = [row, ...more.slice(0, end === -1 ? undefined : end)].map((part) => part.trim()).join(" ");
    return /… ?\(/u.test(line) || (line.includes("…") && !OVER.test(line));
  }
  return false;
}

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
  // (read across the rows: a narrow terminal breaks these lines)
  const across = (all: string[]) => all.map((row) => row.trim()).filter(Boolean).join(" ");
  const under = across(footer);
  const cut = cutItems(footer);
  const has = (wordings: string[], least: number) => cut.some((item) => item.length >= least && begins(item, wordings));
  const shown = above.filter((row) => row.trim() !== "");
  const limit = across(shown.slice(-LIMIT_ROWS)).match(LIMIT)?.at(-1) ?? null;

  const asking =
    agentIsAsking({ rows, cursorRow }) ||
    agentIsAsking({ rows, cursorRow: end }) ||
    footer.some((row) => CHOICE.test(row) || /^\s*❯\s/u.test(row)) || // (or a row of the list of agents is chosen: Enter opens that)
    TAKES_ENTER.test(under) ||
    has(["enter to "], "ent".length);
  const working = hasLiveLine(above) || [...above.slice(-FOOTER_ROWS), under].some((row) => WORKING.test(row));
  const waiting = WAITING.test(under) || has(WAITS, TELLING) || shown.slice(-3).some((row) => WAITING_ABOVE.test(row));
  return {
    typed,
    busy: asking ? "asking" : working ? "working" : waiting ? "waiting" : has(INTERRUPTS, TELLING) ? "working" : has(INTERRUPTS, 1) ? "unclear" : null,
    mayHideWait: cut.length > 0 && (limit !== null || LIMIT_ROW.some((wording) => under.toLowerCase().includes(wording)) || has([...WAITS, ...LIMIT_ROW], 0)),
    limit,
    above: above.join("\n"),
  };
}

/** Does the box hold exactly this message? (A long one is broken into rows wherever they end.) */
export const holds = (prompt: Prompt, message: string) => prompt.typed.replace(/\s+/g, "") === message.replace(/\s+/g, "");

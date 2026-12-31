// The terminal title a program sets (OSC 0 and 2, tmux's pane title), made steady. Agents put a mark
// in front of it that moves while they work: Claude Code a "✳" that becomes a braille dot pattern,
// Codex a braille spinner or a blinking "[ ! ]". The mark says nothing about what the session is, and
// a title in which only the mark moved has not changed.
//
// Imported by the session host and the server: no dependencies, erasable TypeScript only.

/** Stands in a steady title for the mark of an agent, whichever one it showed. The server takes it off; it is kept so far because it says who wrote the title (server/src/sessions/title.ts). */
export const AGENT_MARK = "✳";

/** A steady title is at most this long, in characters. What is shown is shorter still. */
export const STEADY_TITLE_MAX = 300;

/** Looked at of what the program sent; a title can be megabytes. */
const RAW_MAX = 2000;
/** A word that is only a mark: symbols, or one character of a spinner drawn with plain ones. */
const MARK_WORD = /^(?:[\p{So}\ufe0f\u200d·•∙*]+|[|/\\-])$/u;
/** The marks agents use: the braille patterns, the family of small stars, and Codex's "[ ! ]" / "[ . ]". */
const AGENTS_MARK_WORD = /^[\u2800-\u28ff\u2720-\u274b·]\ufe0f?$/u;
const AGENTS_BLINK = /^\[ [!.] \] ?/;

/** One line without the marks in front; "✳ " before it when one of them was an agent's. "" when nothing is left. */
export function steadyTitle(raw: string): string {
  let text = raw.slice(0, RAW_MAX).replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  let byAgent = false;
  for (;;) {
    if (AGENTS_BLINK.test(text)) {
      byAgent = true;
      text = text.replace(AGENTS_BLINK, "");
      continue;
    }
    const word = text.split(" ", 1)[0]!;
    if (word === "" || !MARK_WORD.test(word)) break;
    byAgent ||= AGENTS_MARK_WORD.test(word);
    text = text.slice(word.length).trimStart();
  }
  if (text === "") return "";
  const characters = Array.from(text);
  const cut = characters.length > STEADY_TITLE_MAX ? characters.slice(0, STEADY_TITLE_MAX).join("") : text;
  return byAgent ? `${AGENT_MARK} ${cut}` : cut;
}

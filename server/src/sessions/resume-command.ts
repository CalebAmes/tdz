// The command line that opens a Claude conversation again: the one the session was started with, with "--resume <id>" in
// place of whatever it said about which conversation to open, and without a first prompt (it was said already). Every other
// flag stays exactly as it was written. When it is not certain what a word of the command is, the answer is a refusal and
// not a guess: a wrong one would open another conversation, or say something in this one.
import { CONVERSATION_ID } from "./conversation.ts";
import { cliOf, splitSimpleCommand } from "./command.ts";

// What "claude --help" and the CLI reference list. `value`: takes the next word. `many`: takes every word up to the next flag.
// `maybe`: takes the next word unless it is a flag.
type Takes = "nothing" | "value" | "many" | "maybe";
const words = (text: string) => text.trim().split(/\s+/);

const KEPT = new Map<string, Takes>([
  ...words(`--allow-dangerously-skip-permissions --dangerously-skip-permissions --ax-screen-reader --bare --brief --chrome --no-chrome --disable-slash-commands
    --enable-auto-mode --exclude-dynamic-system-prompt-sections --forward-subagent-text --ide --include-hook-events --include-partial-messages --restricted --safe-mode
    --strict-mcp-config --verbose`).map((flag): [string, Takes] => [flag, "nothing"]),
  ...words(`--agent --agents --advisor --append-system-prompt --append-system-prompt-file --append-subagent-system-prompt --append-subagent-system-prompt-file
    --autocompact --debug-file --effort --fallback-model --max-budget-usd --max-turns --model -n --name --permission-mode --permission-prompt-tool --permission-prompts
    --plugin-dir --plugin-url --remote-control-session-name-prefix --setting-sources --settings --system-prompt --system-prompt-file --system-prompt-snapshot
    --teammate-mode --correlation-id --metadata --ref`).map((flag): [string, Takes] => [flag, "value"]),
  ...words(`--add-dir --allowedTools --allowed-tools --disallowedTools --disallowed-tools --betas --file --mcp-config --tools --channels
    --dangerously-load-development-channels`).map((flag): [string, Takes] => [flag, "many"]),
  ...words("-d --debug --remote-control --rc --prompt-suggestions").map((flag): [string, Takes] => [flag, "maybe"]),
]);

/** Which conversation to open, and things only a first start does: replaced by "--resume <id>". */
const REPLACED = new Map<string, Takes>([
  ["-r", "maybe"], ["--resume", "maybe"], ["--from-pr", "maybe"],
  ["-c", "nothing"], ["--continue", "nothing"], ["--fork-session", "nothing"], ["--init", "nothing"],
  ["--session-id", "value"], ["--prefill", "value"],
]);

/** What cannot be closed and opened again as the same thing. */
const REFUSED = new Map<string, string>([
  ...words("-p --print --output-format --input-format --json-schema --replay-user-messages").map((flag): [string, string] => [flag, "it answers once and ends"]),
  ...words("--bg --background --cloud --remote --teleport --environment --desktop --exec").map((flag): [string, string] => [flag, "its conversation does not run in this terminal"]),
  ...words("-w --worktree --tmux").map((flag): [string, string] => [flag, "it makes its own worktree at every start"]),
  ["--no-session-persistence", "its conversation is not saved"],
  ...words("--init-only --maintenance -h --help -v --version").map((flag): [string, string] => [flag, "it holds no conversation"]),
]);

/** First words that are no prompt: "claude mcp …" is another program. */
const SUBCOMMANDS = new Set(words(`accept-program agents attach auth auto-mode config daemon doctor gateway import install logs mcp migrate-installer plugin plugins purge
  remote-control respawn rm setup-token stop kill ultrareview update upgrade`));

/** A word as written, and as the shell reads it. `loose`: the shell may make several words of it, or none. */
type Word = { raw: string; text: string; loose: boolean };

/** The words of a part of a command that splitSimpleCommand let through: quotes are closed, and nothing in it is more than an argument. */
function split(rest: string): Word[] {
  const found: Word[] = [];
  let word: Word | null = null;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (quote === null && (c === " " || c === "\t")) {
      if (word) found.push(word);
      word = null;
      continue;
    }
    word ??= { raw: "", text: "", loose: false };
    word.raw += c;
    if (quote === null && (c === "'" || c === '"')) quote = c;
    else if (c === quote) quote = null;
    else if (c === "\\" && quote !== "'") {
      const next = rest[++i] ?? "";
      word.raw += next;
      // (inside double quotes a backslash means something only before these)
      word.text += quote === '"' && !'$`"\\'.includes(next) ? c + next : next;
    } else {
      if (quote === null && "$*?[".includes(c)) word.loose = true;
      word.text += c;
    }
  }
  if (word) found.push(word);
  return found;
}

export type Resumed = { command: string; problem: null } | { command: null; problem: string };

/**
 * `command`: as the person wrote it, with its project filled in (see withProject). `id`: the conversation to open; null starts
 * without one. Otherwise why it cannot be done, as the end of a sentence.
 */
export function resumeCommand(command: string, id: string | null): Resumed {
  const no = (problem: string): Resumed => ({ command: null, problem });
  if (id !== null && !CONVERSATION_ID.test(id)) return no("the id of its conversation is not one of Claude's");
  const simple = cliOf(command) === "claude" ? splitSimpleCommand(command) : null;
  if (!simple) return no("its command is more than one start of claude");
  const given = split(simple.rest);
  const kept: string[] = [];
  let prompts = 0;
  for (let i = 0; i < given.length; i++) {
    const word = given[i]!;
    if (word.text === "--") break; // only a prompt can follow
    if (word.loose) return no(`its command has a word only the shell can read: ${word.raw}`);
    if (!word.text.startsWith("-") || word.text === "-") {
      if (prompts === 0 && SUBCOMMANDS.has(word.text)) return no("its command is not a conversation");
      prompts++;
      continue;
    }
    const equals = word.text.startsWith("--") ? word.text.indexOf("=") : -1;
    const flag = equals < 0 ? word.text : word.text.slice(0, equals);
    const refused = REFUSED.get(flag);
    if (refused !== undefined) return no(`it was started with ${flag}: ${refused}`);
    const replaced = REPLACED.get(flag);
    const takes = replaced ?? KEPT.get(flag);
    const isFlag = (next: Word | undefined) => next === undefined || next.text.startsWith("-");
    if (takes === undefined && !flag.startsWith("--")) return no(`its command has a flag TDZ does not know: ${flag}`);
    // Not known, and the next word could be its value or a prompt.
    if (takes === undefined && equals < 0 && !isFlag(given[i + 1])) return no(`its command has a flag TDZ does not know: ${flag}`);
    const own = [word.raw];
    if (equals < 0) {
      if (takes === "value" && given[i + 1]) own.push(given[++i]!.raw);
      else if (takes === "maybe" && !isFlag(given[i + 1])) own.push(given[++i]!.raw);
      else if (takes === "many") while (!isFlag(given[i + 1])) own.push(given[++i]!.raw);
    } else if (takes === "many") {
      while (!isFlag(given[i + 1])) own.push(given[++i]!.raw);
    }
    if (replaced === undefined) kept.push(...own);
  }
  return { command: [simple.program, ...(id === null ? [] : ["--resume", id]), ...kept].join(" "), problem: null };
}

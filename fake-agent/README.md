# fake-agent

An offline stand-in for the three agent CLIs TDZ runs: **claude** (Claude Code),
**codex** and **opencode**. It takes the same commands and resume flags, draws
the same kind of terminal UI, waits for the same kind of key presses, and
answers with neo-Tokyo themed filler text. It exists so that TDZ's terminal
handling can be built and tested without the real tools or a network.

It has no dependencies. Node 22.18 or newer runs the TypeScript sources directly.

## Running it

```sh
bin/fake-agent --flavor claude|codex|opencode [arguments of the real tool]
bin/claude      # same as: bin/fake-agent --flavor claude
bin/codex
bin/opencode
```

Put `bin/` first in `PATH` and the commands you would type for the real tools
start the fake ones:

```sh
PATH="$PWD/bin:$PATH" claude -r
```

With a terminal on stdin and stdout the session is interactive. Otherwise, or
with the one-shot form, one prompt (from the arguments, else from stdin) is
answered on plain stdout and the program exits.

### claude — inline UI, like Claude Code

| | |
|---|---|
| `claude` / `claude "prompt"` | interactive, optionally with a first prompt |
| `claude -p "prompt"` | one-shot: prints the answer only |
| `claude -p "/usage"` | prints made-up limits; with `--output-format stream-json` as the real one does (see "Usage") |
| `claude auth login` | pretends to sign in: Enter succeeds, `no` is a wrong code, Ctrl-C leaves (see "Usage") |
| `claude -c` | continue the latest conversation of this folder |
| `claude -r [id]` | resume by id; without an id, pick from a list |
| `--model <name>`, `--dangerously-skip-permissions`, `--version`, `--help` | |
| `-n, --name`, `--permission-mode`, `--append-system-prompt` | accepted, without effect |
| `--settings <file-or-json>` | extra settings; its hooks are run (see "Hooks") |
| `--add-dir <dir>` | another folder to work in (repeatable); shown as "also: …" in the welcome box |

Slash commands: `/help` `/clear` `/compact` `/model` `/exit` (`/quit`).
Keys: Enter sends, Ctrl-J adds a line, Esc interrupts an answer, Shift-Tab
cycles the mode shown under the input box, Ctrl-C interrupts or clears the
input and pressed twice exits (code 130), Ctrl-D exits (code 0). The permission
dialog takes arrows + Enter, the numbers 1-3, or Esc for "no".

### codex — inline UI, like the Codex CLI

| | |
|---|---|
| `codex` / `codex "prompt"` | interactive |
| `codex exec "prompt"` | one-shot: answer on stdout, progress on stderr |
| `codex resume [--last] [id]` | resume by id, the latest, or pick from a list |
| `codex app-server` | answers `initialize` and `account/rateLimits/read` with made-up limits (see "Usage") |
| `-m, --model <name>`, `--full-auto` (never asks), `--version`, `--help` | |
| `-c, --config key=value` | config overrides (repeatable); `notify=[…]` is run (see "Hooks") |

Slash commands: `/help` `/new` `/status` `/quit` (`/exit`). Keys as for claude.
The approval prompt takes arrows + Enter, 1-3, or y / a / n, Esc for "no".

### opencode — full-screen UI on the alternate screen

| | |
|---|---|
| `opencode [project]` | interactive, optionally in another folder |
| `opencode run "prompt"` | one-shot |
| `-c, --continue`, `-s, --session <id>` | continue the latest session of this folder, or one by id |
| `--prompt <text>`, `-m, --model <name>`, `--version`, `--help` | |

Slash commands: `/help` `/new` `/sessions` `/exit`. Keys: Enter sends, Ctrl-J
adds a line, Esc interrupts, PgUp/PgDn scroll, Ctrl-C clears the input and
exits when it is empty (code 130). The permission panel takes arrows + Enter
or y / a / n, Esc for "no". `/help` shows the id of the current session.

## What it does with a prompt

It "thinks" behind a spinner, runs zero to three fake tool calls (read, edit,
shell), streams an answer word by word, and for about one prompt in three asks
for permission first and waits. Answering "no" ends the turn with a short
acknowledgement; "don't ask again" holds for the rest of the session. Nothing
is really read, edited or run.

### Hooks

The stand-ins honour the real tools' launch-time hooks, so that whatever hosts them can react to
"the agent needs you" without the real tools:

| | when | how the command is run |
|---|---|---|
| claude `--settings` → `hooks.Notification` | a permission dialog comes up | through the shell, with `{"hook_event_name":"Notification","message":"Claude needs your permission to use Bash","notification_type":"permission_prompt","session_id":…,"cwd":…}` on stdin |
| claude `--settings` → `hooks.Stop` | a turn ends (not when it is interrupted) | through the shell, with `{"hook_event_name":"Stop",…}` on stdin |
| claude `--settings` → `hooks.UserPromptSubmit` | a prompt is sent | through the shell, with `{"hook_event_name":"UserPromptSubmit","prompt":…}` on stdin |
| claude `--settings` → `hooks.StopFailure` | a turn ends because a limit is used up, instead of `Stop` | through the shell, with `{"hook_event_name":"StopFailure","error":"rate_limit","last_assistant_message":"You've hit your session limit · resets 3:45pm",…}` on stdin |
| claude `--settings` → `hooks.SessionStart` | a conversation is opened: `"source"` is `startup`, `resume` or `clear` | through the shell, with `{"hook_event_name":"SessionStart","source":…}` on stdin |
| codex `-c 'notify=["prog","arg"]'` | a turn ends | `prog arg '{"type":"agent-turn-complete","last-assistant-message":…,"input-messages":[…],…}'` |

Stop also gets `background_tasks`, and with `FAKE_AGENT_PROJECTS=1` every hook of claude gets `transcript_path`.

Only `"type": "command"` hooks are run; matchers are ignored. `notify` must be an array of
double-quoted strings. Hook commands run detached from the terminal, their output is discarded and
they are killed after ten seconds; the agent never waits for them. opencode has no hooks.

### Test hooks

Words in a prompt that trigger special behaviour (also listed by `--help` and `/help`):

| word | effect |
|---|---|
| `danger` | always ask for permission before a tool call |
| `spam` | print about 2000 lines as fast as possible |
| `long` | a very long answer (about a minute at normal speed) |
| `wide` | lines wider than the terminal, and a table |
| `unicode` | CJK, emoji, box drawing and combining characters |
| `write` | really append to `fake-agent-notes.md` in the working directory |
| `limit` | claude: use up the session limit for a minute, `limit 20s` or `limit 5m` for that long (see "Limits") |
| `crash` | fail with an error, exit code 1 |
| `exit N` | answer, then exit with code N |
| `background` | claude: leave a real `sleep 300` running below a shell, as the real one starts its commands, which ends with the agent; it is counted under the input box |
| `stubborn` | claude: take 4 seconds to end when it is asked to |
| `reask` | claude: when this conversation is opened again, ask "Resume this conversation?" first |
| `recap` | claude: the same, with "Resume from summary" among the answers |
| `unmovable` | claude: this conversation does not open in another account |

`write`, `claude auth login` and `FAKE_AGENT_PROJECTS` are the only things that ever write outside the state folder; the second
writes one marker file into the folder `CLAUDE_CONFIG_DIR` names.

### Limits

After the word `limit` in a prompt every prompt to that claude account, in any session, ends with the real one's
message until the reset, and `/usage` says the same. `FAKE_AGENT_SPEED` does not change the time. More words
in the same prompt say what happens next:

| words | effect |
|---|---|
| `limit 20s` | the message, and the input box |
| `limit 20s menu` | a menu as well, which offers to wait and to pay |
| `limit 20s wait` | it waits for the reset by itself, says so under the input box, and continues |
| `limit 20s again` | the first prompt after the reset uses it up again, for as long |
| `limit weekly` | the weekly limit, for three days |

It is kept in the file `limit.json` in the state folder (or the account's own); remove that to end it.

### Usage

What `claude -p "/usage"` and `codex app-server` say is picked by `FAKE_AGENT_USAGE`, or, without it,
by the first line of the file `usage` in the state folder, which can be changed while TDZ runs. It is one word for
both, or one each: `claude=high,codex=hang`.

| word | effect |
|---|---|
| `normal` | a session limit, a weekly one and one for a single model; for codex 5 hours and a week (the default) |
| `high` | close to the limits, one of them critical; paid credits on top |
| `past` | the reset time of the first limit is over |
| `partial` | fields missing, null or unknown |
| `none` | no limits in the answer |
| `api-key` | signed in with an API key, which has no limits |
| `signed-out` | nobody is signed in |
| `broken` | output that is cut off |
| `hang` | never answers and ignores a polite end |

With `CLAUDE_CONFIG_DIR` set, claude answers for the account in that folder instead: with the scene in its own file
`usage` if it has one, signed out until `claude auth login` was run with that folder, and after that with other
percentages than the first account's.

### Exit codes

0 normal · 1 crash, or nothing to resume · 2 bad usage · 130 left with Ctrl-C (or SIGINT) ·
143 SIGTERM · 129 SIGHUP · N for `exit N`. On every one of these paths the terminal is put
back first: raw mode off, cursor shown, bracketed paste off, alternate screen left.

## Environment

| variable | meaning |
|---|---|
| `FAKE_AGENT_SPEED` | speed multiplier: `2` is twice as fast, `0.5` half as fast, `0` or `instant` removes all delays (for tests) |
| `FAKE_AGENT_SEED` | any text; the same seed gives the same answers, tool calls and permission questions |
| `FAKE_AGENT_HOME` | where sessions are saved; default `data/fake-agent` at the top of the TDZ repository |
| `FAKE_AGENT_USAGE` | which made-up limits to show (see "Usage") |
| `FAKE_AGENT_PROJECTS` | `1`: claude saves its conversations where the real one does (see "Sessions") |
| `NO_COLOR` | when set, no colours (bold, dim and inverse remain) |

## Sessions

Every conversation, one-shot runs included, is saved as
`$FAKE_AGENT_HOME/sessions/<flavor>/<id>.json` with its prompts, answers, folder
and times. Resuming prints the saved transcript and carries on in the same file.

With `FAKE_AGENT_PROJECTS=1` claude saves them as `projects/<folder>/<id>.jsonl` in its config folder instead: the one
`CLAUDE_CONFIG_DIR` names, else `~/.claude`. Never set it with your own home folder. A conversation that was had in another
config folder then brings up a question on resuming, as with the real one: exit, change login, or continue in a copy, which
gets an id of its own. `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` skips the question.

## Layout of the code

| file | what is in it |
|---|---|
| `src/main.ts` | entry point: flavour, interactive or one-shot, exit codes, signals |
| `src/args.ts` | the command lines of the three tools, help and version texts |
| `src/engine.ts` | what a turn consists of (`planTurn`) and how it is played (`runTurn`), test hooks, speed |
| `src/conversation.ts` | a running conversation: asks the engine, records the session |
| `src/history.ts` | saved sessions |
| `src/ipsum.ts` | the word bank and everything generated from it |
| `src/render.ts` | answer blocks to terminal lines or markdown; boxes and tables |
| `src/term.ts` | ANSI, colours, text width, key decoding, raw mode and restore |
| `src/title.ts` | the terminal title, as each of the three sets it |
| `src/hooks.ts` | the launch-time hooks (`--settings`, `-c notify=`) and running them |
| `src/editor.ts`, `src/select.ts` | the input line and choice lists |
| `src/live.ts`, `src/inline.ts` | the inline UI shared by claude and codex |
| `src/flavors/claude.ts`, `codex.ts` | their looks ("skins" for the inline UI) |
| `src/flavors/opencode.ts` | the full-screen UI |
| `src/login.ts` | `claude auth login` |
| `src/limit.ts` | a limit that is used up |
| `src/usage.ts` | the made-up limits of `/usage` and `app-server` |
| `src/oneshot.ts` | plain output for `-p` / `exec` / `run` |

## Checks

```sh
npm test            # node --test: unit tests, and the CLIs run as child processes
npm run typecheck
```

The tests do not need a terminal. The interactive UIs are checked by driving
them through a pseudo-terminal; that driver is not part of this package yet.

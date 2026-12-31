# host — the session host

One small detached process per TDZ session. It owns the pseudo-terminal the agent runs in, so the
TDZ server can be restarted (or crash) at any time without touching running agents; the server is
only a client of the host's unix socket. The host also keeps the current screen in a headless
terminal emulator, so a viewer that attaches late is given exactly what is on screen, then the live
stream from that point.

    node host/src/main.ts <sessionDir>

The server never runs that by hand; it uses `src/client.ts`:

| | |
|---|---|
| `launchHost(dir, meta)` | writes `meta.json`, starts a detached host, resolves with its first state |
| `connectHost(socketPath)` | a connection: `state`, `input`, `resize`, `snapshot`, `stop`, `onOutput`, `onState`, `onClose`, `close` |
| `readState(dir)`, `readFinalSnapshot(dir)` | what a host left on disk (for sessions that have ended) |
| `isAlive(pid)`, `defaultSocketPath(dir, id)` | helpers |

The wire format and every file name are defined in `src/protocol.ts`, which is the contract with the server.

## Files in a session directory

| file | written by | what |
|---|---|---|
| `meta.json` | server | what to run: program, arguments, folder, environment, size, socket path |
| `state.json` | host | pids, running/exited, exit code or signal, error, times, last line, title, size. Rewritten atomically: at start, at exit, and at most every 5 s while something changed |
| `output.log` | host | every byte the command printed. Past 16 MB it becomes `output.log.1` (one old part is kept) |
| `final.json` | host | the screen (with scrollback) at the moment the command exited |
| `host.log` | host | the host's own diagnostics; normally empty |
| `host.sock` | host | the socket; removed on exit. Lives under the system temp dir instead when the path would be too long for macOS |

`state.json` only says `"exited"` once `final.json` and the complete `output.log` are on disk. A
`state.json` that says `"running"` while its `hostPid` is dead means the host itself was killed.

## What it does, briefly

- Output goes three ways: appended to the log, into the emulator, and to every connection.
- A snapshot reflects exactly the output sent on that connection before it; the connection's later
  frames are held back until the snapshot has been sent.
- `lastOutputAt` in the state means "the screen last changed": about once a second the host compares
  the text of the visible rows (and how far it has scrolled) with what it saw before. A spinner
  counts; a dialog repainted identically does not.
- `asking` in the state is worked out at that same look: true while the bottom of the visible
  screen shows one of the agents' known question wordings (`shared/asking.ts`, the list the
  browser's compose bar also uses). The server turns it into the session's "needs you".
- `title` in the state is the terminal title the program set (OSC 0 or 2), read at that look too and
  made steady (`shared/titles.ts`): one line, bounded, and a mark in front that moves while an agent
  works is always the same one, so a spinner is no news. Which titles are worth showing is the
  server's to decide (`server/src/sessions/title.ts`), and for a session in tmux it asks tmux instead.
- The host answers the program's questions to the terminal (cursor position, device attributes,
  colours) itself, so there is exactly one answer however many viewers are attached. Viewers must
  not answer.
- Stop acts on everything below the command, found with `ps` at every step (an interactive shell
  gives each job its own process group, so the command's own group is not enough): polite is
  hang-up, then terminate, then kill, 3 s apart; now is kill. When the command itself goes at the
  first signal but something it started does not, the session is reported as exited at once and
  the host stays a few seconds longer to finish the steps. A command that exits by itself is not
  cleaned up after.
- A client that sends nonsense or stops reading is dropped; it never slows the terminal or the
  other clients. If the command prints faster than the emulator or the disk can take, the terminal
  is paused, so memory stays bounded.
- SIGHUP is ignored. SIGTERM or SIGINT stops the command politely (a second one: at once) and then
  the host leaves the normal way, final files included.
- The umask: the server runs with 077 and a host inherits that, but the command is the person's own
  program. `launchHost(dir, meta, { userUmask })` hands the person's umask over in the host's
  environment (`TDZ_USER_UMASK`); the host switches to it only while it forks the command. Every file
  the host writes has an explicit private mode (0600; the session folder 0700), whatever the umask.

## Code

| file | what is in it |
|---|---|
| `src/protocol.ts` | the contract: file names, types, frame types |
| `src/main.ts` | the host process: wiring, state, flow control, exit |
| `src/screen.ts` | the emulator: snapshot, last line, answers to terminal queries |
| `src/clipped-view.ts`, `src/sgr-repair.ts` | two corrections to what the emulator's serializer would otherwise write (cells beyond the right edge; lost bold) |
| `src/hub.ts` | the socket server and per-connection ordering and limits |
| `src/output-log.ts` | the log with rotation |
| `src/stopper.ts`, `src/process-tree.ts` | stop: signals to the command's process tree |
| `src/final-output.ts` | works around node-pty dropping the last output of an exiting command |
| `src/meta.ts`, `src/files.ts`, `src/frames.ts` | reading meta.json, atomic JSON files, framing |
| `src/client.ts` | what the server imports: `connection.ts`, `launch.ts`, `session-dir.ts` |

## Poking one by hand

Start a session without the server (from the repository root):

    node --input-type=module -e '
      import { launchHost, defaultSocketPath } from "./host/src/client.ts";
      const dir = "/tmp/tdz-try";
      console.log(await launchHost(dir, { id: "try", file: "/bin/sh", args: [], cwd: "/tmp",
        env: { PATH: process.env.PATH, PS1: "try$ " }, cols: 80, rows: 24,
        socketPath: defaultSocketPath(dir, "try") }));'

Look at it:

    cat /tmp/tdz-try/state.json          # pids and status
    tail -c 300 /tmp/tdz-try/output.log  # raw output
    cat /tmp/tdz-try/host.log            # anything the host complained about

Type into it, print the screen, stop it:

    node --input-type=module -e '
      import { connectHost } from "./host/src/client.ts";
      const c = await connectHost("/tmp/tdz-try/host.sock");
      c.onClose(() => console.log("closed:", c.state.status, c.state.exitCode, c.state.signal));
      c.input("echo hello from $$\r");
      setTimeout(() => c.snapshot((s) => { console.log(s.data); c.stop("polite"); }), 300);'

Ending a session from a shell: `kill <hostPid>` stops the command and lets the host write its
final files. `kill -9 <hostPid>` leaves no final files (the command gets a hang-up from the kernel).

## Tests

    npm test -w host        # real processes in temp dirs, about half a minute
    npm run typecheck -w host

The host reads two environment variables so tests need not wait or write much:
`TDZ_STOP_STEP_MS` (the 3 s between stop signals) and `TDZ_LOG_ROTATE_BYTES` (the 16 MB).

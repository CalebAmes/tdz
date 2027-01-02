# TDZ

TDZ (temporal dead zone) runs Claude Code, Codex, and opencode in real terminals on your machine and puts them in the browser. You can start an agent from your desk, walk away, and answer its question from your phone.

It is meant for a Mac or Linux box that only you can reach, like a home server on Tailscale. There is no login, so read [Security](#security) before you put it anywhere else.

![The dashboard with four sessions and what each one is waiting for](docs/images/zone.webp)

## What it does

- **Sessions keep running.** Each one lives in a separate process, so closing the tab or restarting TDZ does not touch it. A reboot does end them.
- **It tells you when an agent is waiting.** A card says NEEDS YOU when the agent asks something and YOUR TURN when it is done. It can also send a notification to your phone.
- **It works on a phone.** There is a row of keys for Esc, arrows, Ctrl, and Tab, plus a normal text box for writing prompts. The same session can be open on your phone and your desktop at once.
- **It shows how much of your limits is used.** Claude Code and Codex, always in sight: at the foot of the sidebar, or in the top bar on a phone. Open it for every limit and when it resets.
- **More than one Claude Code account.** Add a second one, sign in to it once, see what each has left, pick one when you start a session, and move a running session to another one. See [Accounts](#accounts).
- **It shows what an agent will read.** Point it at the folder where you keep your agents and it finds every 'AGENTS.md', 'CLAUDE.md', and skill, including the ones inherited from folders above. You can edit them right there. The files stay where they are.
- **It reads your notes.** Any 'kb' folder of markdown or HTML next to your agents can be read, searched, and edited.
- **The list is in your order.** Drag a session to where you want it, or press Alt+Shift+Up and Down on the one that has the focus. It is the same on every device. Sessions that ended are folded to one line, a click away.
- **Themes.** Six dark and calm ones (Night city, Concrete, Deep sea, Midnight, Forest, Slate), or the original, loud and printed, with characters and a living city. Chosen under System, for all your devices; the icon follows.
- **Zen mode.** Cmd+. leaves only your sessions, in a dark, quiet look with five color themes. Cmd+. again brings everything back.
- **Worktrees.** A session can start on a new branch in a new git worktree.
- **tmux.** If you have tmux, TDZ starts its sessions in it, so you can pick them up from any terminal. You can turn that off under System. You can also attach to the tmux sessions you already have.

| | |
|---|---|
| ![A session on the desktop](docs/images/session.webp) | ![An agent, its skills, and the folders it inherits from](docs/images/agent.webp) |

<p>
  <img src="docs/images/phone-zone.webp" width="280" alt="The dashboard on a phone">
  <img src="docs/images/phone-session.webp" width="280" alt="A session on a phone, with the key row and the text box">
</p>

## Run it

You need Node 22.18 or newer. The server is TypeScript that Node runs directly, so only the frontend has a build step.

```sh
git clone https://github.com/CalebAmes/tdz.git
cd tdz
npm install
npm run build
npm start        # http://localhost:3333
```

To try it without real agents, turn on the stand-in agents under System. They look like the real tools and answer with nonsense. There is an example agents folder in [examples](examples/README.md).

## Use it from your phone

TDZ only listens on your machine by default. With Tailscale this gives it an https address on your tailnet:

```sh
tailscale serve --bg 3333
```

TDZ asks Tailscale for the names of the machine when it starts and accepts those. Any other name has to be added to `allowedHosts`. For notifications on an iPhone, open the https address and add TDZ to the Home Screen first.

## Accounts

The Claude Code account you have needs no setup, and TDZ changes nothing about it. To add another, press **Add account** in the open usage panel or under System, give it a name, and sign in: Claude Code's own sign-in opens in a terminal. From then on New session asks which account to use, and a session's label has the color of its account.

An added account has a folder of its own, like `~/.claude-work`, and sessions in it get that as `CLAUDE_CONFIG_DIR`. Unless you turn sharing off, the folder has links to the settings, skills, commands, agents, rules, conversations, and file history in `~/.claude`, imports your `CLAUDE.md`, and uses the same plugins. MCP servers you added yourself and the folders you trust belong to one account, so those you set up again. The Agents pages and the hook check look at the first account.

Press the account's name in the bar above a running Claude Code session (a small ring on the phone), then the account to go to, and **Switch**. That moves this one session and keeps the conversation. Nothing else changes: not the other sessions, not the logins, not the account new sessions start with. Claude Code closes and opens again for it, so what it runs in the background stops, and it asks again for what you allowed for the session. In the middle of a turn, TDZ can wait for the turn to end. If it does not open there, TDZ says so and offers to reopen it where it was. Both accounts have to share their conversations. It works for sessions started in TDZ, not for tmux sessions you only opened in it. A session that was running before you updated TDZ needs one more message first, so that TDZ learns which conversation it is in.

Turn sharing off for an account that is your employer's. Removing an account makes TDZ forget it; its folder stays.

## Usage limits

TDZ can do two things when Claude Code stops on a usage limit. Both are off until you turn them on.

- **Switch to another account**, if you have added one. It reads what the other accounts have left and moves the session to the one with the most room, if that has every limit under 95%. There it sends "continue working". If no account has room, the session stays. If another one resets earlier than its own, the session moves then. This works for the session limit and the weekly limit for all models.
- **Continue after the reset.** TDZ sends "continue working" a minute after the session limit has reset. The session shows when. If Claude Code waits for the reset by itself, TDZ only steps in when it did not continue.

Open your usage at the bottom left to set them for all sessions, or press the account's name above a session to set them for that one. A session follows the general setting until you choose something else for it.

A session is not moved while it runs something in the background, as that would end. You can still switch it by hand. One reset moves a session once at most, and it does not go back by itself. Should Claude Code ask something when it opens in the other account, the session says that it needs you, and TDZ sends the message once you have answered, within about ten minutes. Claude Code reads the whole conversation again in the other account, which counts toward that account's limits.

Under **Send later**, in the same place, you can set any message for a time of your own. TDZ types only into an empty input box, never into a question, a menu, or text you have begun. If it cannot be sure, it sends nothing and the session says "not sent". TDZ has to be running, and the computer awake, within half an hour after the reset.

## Security

Anyone who can reach the port can run commands as you. Keep it on your machine or on a private network like Tailscale, and never on the open internet.

TDZ does protect you from other websites in your browser. It refuses requests for a name it does not know, requests that come from another page, and being loaded inside a frame. HTML files from your notes open in a sandbox. It does not protect you from other people or programs on the same machine.

While a page is open, TDZ asks Claude Code and Codex every 10 minutes how much of your limits is used, each only if you started a session with it in the last 30 days or added an account for it. It does that by running `claude -p "/usage"` and `codex app-server` for a few seconds. That uses no tokens. TDZ does not read your logins, and keeps only the limits, the plan name, and any credits. Under System you can have each of them always or never shown instead. One that is not shown is not asked.

## Settings

Copy `tdz.config.example.json` to `tdz.config.json`, or use environment variables.

| Setting | Environment | Default | What it does |
|---|---|---|---|
| `host` | `TDZ_HOST` | `127.0.0.1` | The address to listen on |
| `port` | `TDZ_PORT` | `3333` | The port |
| `allowedHosts` | `TDZ_ALLOWED_HOSTS` | none | More names this machine can be reached by |
| `fakeAgents` | `TDZ_FAKE_AGENTS=1` | `false` | Start with the stand-in agents on |
| `maxSessions` | `TDZ_MAX_SESSIONS` | `32` | How many sessions can run at once |
| `dataDir` | `TDZ_DATA_DIR` | `./data` | The database, session logs, and trash |
| `tmuxPath` | `TDZ_TMUX` | from your shell | Which tmux to use |
| `allowOutsideHome` | `TDZ_ALLOW_OUTSIDE_HOME=1` | `false` | Allow agent folders outside your home folder |
| `pushContact` | `TDZ_PUSH_CONTACT` | `mailto:tdz@localhost` | The contact that push services are given |
| `pushAllowPrivate` | `TDZ_PUSH_ALLOW_PRIVATE=1` | `false` | Allow push services on private addresses |

## Work on it

```sh
npm run dev         # http://localhost:5173, reloads as you edit
npm test
npm run typecheck
```

| Folder | What is in it |
|---|---|
| `server` | The API, the database, and everything that starts a session |
| `host` | The small process that owns one terminal ([more](host/README.md)) |
| `web` | The React app ([more](web/README.md)) |
| `fake-agent` | The stand-in agents ([more](fake-agent/README.md)) |
| `shared/api.ts` | The types the server and the browser share |
| `docs` | [How a session is started](docs/launch-pipeline.md), [how agents are found](docs/agents-in-place.md), [the look](docs/design-direction.md), and [known issues](docs/known-issues.md) |

The waiting and done states are tested with the real Claude Code. Codex and opencode are only tested with the stand-ins so far.

## License

[MIT](LICENSE)

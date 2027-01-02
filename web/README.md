# @tdz/web

The TDZ browser app: Vite + React + TypeScript + react-router, plain CSS.
The dashboard of sessions, the new-session flow, and a live terminal
(xterm.js) that several devices can share. The Agents pages show the agent folders
the person keeps (instructions, skills, the cascade of context from folder to folder), edit those files in
place and start sessions from them. The Archive reads, searches and
edits the knowledge bases (folders of markdown, HTML and text files) where they are.

## Run

```sh
npm run dev        # dev server on http://localhost:5173
npm run build      # type-check, then build into dist/
npm run preview    # serve dist/ on http://localhost:4173
npm run typecheck
npm test           # node --test: the pure logic in src/lib (no browser needed)
npm run sprites    # redraw the sprite sheets and icons from sprites/*.ts
```

The dev and preview servers pass `/api`, `/ws` and `/kb` on to the TDZ server at
`http://127.0.0.1:3333` with the Host and Origin headers unchanged. Set
`TDZ_BACKEND=http://127.0.0.1:PORT` to point them somewhere else. Without a
server the app still runs and shows NO SIGNAL. The TDZ server itself serves the
built `dist/`, under a strict Content-Security-Policy (no inline scripts).

Everything the server offers is described in `../shared/api.ts`; the app imports
its types and constants straight from that file.

Nothing is loaded from the network at runtime: fonts are bundled. The UI fonts
come from the `@fontsource/*` packages (Anton, Barlow Condensed, IBM Plex Sans
Condensed, and the kana of Dela Gothic One); small Japanese labels and any kanji use the
system's own Japanese gothic (Hiragino on Apple devices). The monospace font is the complete
JetBrains Mono (no ligatures) from the `jetbrains-mono` package, because the
terminal needs its box-drawing and symbol glyphs; symbols it lacks (⏺ ⏵ ✻ …) come
from Noto Sans Symbols 2 instead of the system's colour emoji (`src/styles/fonts.css`).

## Where things are

| What | Where |
|---|---|
| Design tokens (colours, type, spacing, layout sizes, agent colours, terminal palette) | `src/styles/tokens.css` |
| Reset, app frame, shared page furniture | `src/styles/base.css` |
| Effects, all under the one FX switch (page wipe, entrances, leaving, the ink wipe on a state change, loading screentone, focus ring, caution stripes, registration marks) | `src/styles/effects.css` |
| The night city behind the pages (sky, moon, grain; the skyline on a canvas; a lamp per running session; weather) | `src/components/Background.tsx`, `src/components/NightSky.tsx`, `src/components/city/` |
| The opening title card with the cast (once per visit) | `src/components/TitleCard.tsx` |
| The cast: which pixel character stands in for which kind of session | `src/components/characters.ts`, `src/components/Sprite.tsx` |
| The one clock that animates every sprite (a few wake-ups a second instead of sixty) | `src/components/spriteClock.ts`, `src/lib/spriteFrames.ts` |
| "Nothing here" and "still loading" in the app's look | `src/components/EmptyState.tsx`, `.skeleton` in `src/styles/effects.css` |
| Lists whose items leave with an animation and close the gap without a jump | `src/hooks/useLingering.ts` (`src/lib/linger.ts`), `src/hooks/useFlip.ts` |
| Reusable components, each with its own CSS file | `src/components/` |
| Pages, one per route | `src/pages/` |
| The only code that calls the server over HTTP (adds the `X-TDZ: 1` header) | `src/api.ts` |
| A WebSocket that reconnects by itself (backoff 0.5 s to 5 s) | `src/lib/liveSocket.ts` |
| The live session list, fed by `/ws/events`, with an HTTP fallback | `src/stores/sessions.tsx` |
| busy / idle / needs you / your turn / quiet / dead / lost, derived from what the server reports; the order of the lists; the counts (unit-tested) | `src/lib/sessionState.ts` |
| How each of those states is drawn (light, sprite animation, colour), when a card gets an ink wipe, how long an arrival plays (unit-tested) | `src/components/sessionLook.ts` |
| What a session is called: a typed name, else the title its program set with the made-up name in small, else the made-up name; the folder shown with it (unit-tested here) | `../shared/session-name.ts` |
| Stop, kill, restart, delete, rename, with error toasts | `src/hooks/useSessionActions.ts` |
| Telling the person a session wants them: the tab's count and dot, toasts with GO, browser notifications, the tick (see "Signals") | `src/components/signals/SignalWatcher.tsx`, `src/lib/notify.ts` (unit-tested), `src/lib/favicon.ts`, `src/lib/tick.ts` |
| Push: what stands in a device's way (unit-tested), subscribing, the service worker | `src/lib/push.ts`, `src/components/signals/pushClient.ts`, `public/sw.js` |
| What this browser was asked to do (sound, notifications, which push device it is, the sidebar and the TMUX section folded away, the ended sessions unfolded), in localStorage | `src/lib/devicePrefs.ts` |
| The main navigation: the desktop sidebar, wide or folded to a rail of icons, and the phone's tab bar (see "The sidebar") | `src/components/NavBar.tsx` |
| The app's own keyboard shortcuts, Cmd and one key (what counts as one is unit-tested) | `src/lib/shortcuts.ts` |
| Putting the sessions in order: the pointer, the keys and the drawing; where a dragged row lands (unit-tested); what a move changes, shared with the server (unit-tested here) | `src/hooks/useReorder.ts`, `src/lib/reorder.ts`, `../shared/session-order.ts` |
| Which session Cmd+Down and Cmd+Up open (unit-tested) | `src/lib/sessionWalk.ts`, used by `src/pages/Sessions.tsx` |
| The ended sessions folded to a line (see "The ended sessions"): which ones, what the line says (unit-tested); the remembered choice; the line | `src/lib/sessionState.ts`, `src/hooks/useEndedFold.ts`, `src/components/EndedFold.tsx`; the heading it shares with TMUX: `src/components/FoldHead.tsx` |
| The server's settings, shared by the app; a switch for one of them | `src/stores/settings.tsx`, `src/components/ServerSwitch.tsx` |
| A setting with a few fixed choices | `src/components/Choice.tsx` |
| SIGNALS and AGENT HOOKS on the SYSTEM page | `src/components/signals/` |
| How much of each account's limits is used: which limit stands for an account, colors, reset times, every missing state, in words (unit-tested) | `src/lib/usage.ts` |
| The same on screen: the sidebar's rows and panel, the phone's line and sheet, the switches on the SYSTEM page (see "Usage") | `src/components/usage/`, `src/stores/usage.ts` |
| The accounts of a CLI: which one a start begins with, how a sign-in went (unit-tested) | `src/lib/accounts.ts`, `src/stores/accounts.ts` |
| Moving a running session to another account: who is offered it, what the dialog says, the server's reasons in short (unit-tested) | `src/lib/switching.ts` |
| Adding, signing in, the list on the SYSTEM page, the choice at a start, moving a running session (see "Accounts") | `src/components/accounts/` |
| The MCP servers an agent folder is given, grouped by CLI (unit-tested), and their panel | `src/lib/mcp.ts`, `src/components/agents/McpPanel.tsx` |
| The terminal (see below) | `src/components/terminal/` |
| The new-session dialog (a route: `/sessions/new`) | `src/components/new-session/` |
| The folder that dialog starts from: one the person chose, else the home folder for a shell and the folder used last for an agent (unit-tested) | `src/lib/startFolder.ts` |
| The agent roots and the agents found under them (GET /api/agents), loaded once the server is reachable and again after every change | `src/stores/agents.tsx` |
| The tree of agents under a root, cascade labels, instruction names and links, routes, name checks (unit-tested) | `src/lib/agents.ts` |
| The Agents pages' pieces: the tree, the cascade and its levels, the agent header, launch picker, dialogs, context settings, the notice about old links | `src/components/agents/` |
| The editor (CodeMirror 6 in the app's theme, save with a conflict check, unsaved-changes guard, skill file list); `FileEditor` takes load/save callbacks and is shared with the Archive | `src/components/editor/` |
| The small coloured agent name on session cards, rows and the terminal header | `src/components/agents/AgentName.tsx` |
| The knowledge bases the server found (GET /api/kb/sources), refreshed while the Archive is on screen | `src/stores/archive.tsx` |
| Archive addresses, links inside documents, names for new documents (unit-tested) | `src/lib/kb.ts` |
| The document tree from the flat file list; front matter; search marks; heading anchors (all unit-tested) | `src/lib/kbTree.ts`, `src/lib/frontMatter.ts`, `src/lib/marks.ts`, `src/lib/slug.ts` |
| Markdown → sanitised HTML (marked + DOMPurify, every address rewritten) | `src/components/archive/markdown.ts` |
| The Archive's pieces: source cards, search box and results, document tree, the reading view, the sandboxed HTML frame, dialogs | `src/components/archive/` |
| Profiles editor on the SYSTEM page | `src/components/ProfilesEditor.tsx` |
| Git as the app shows it: branch-name check and suggestion, where a new worktree goes, the one-line summary of a checkout (unit-tested) | `src/lib/git.ts` |
| The "git · …" row under a folder box and the worktree choice behind it, an agent's project, the worktrees of a repository, the repositories among the recent folders | `src/components/git/` |
| The tmux list as drawn, the status line, the attach command (unit-tested) | `src/lib/tmux.ts` |
| The TMUX section (Sessions page, Zone), the poll behind it, the TMUX mark, the setting on the SYSTEM page | `src/components/tmux/` |
| A session's small marks on cards, rows and the terminal header: git branch (dot = uncommitted, WT = worktree), TMUX | `src/components/SessionMarks.tsx` |
| A quiet row that opens to show options most starts do not need | `src/components/Fold.tsx` |
| Server link state: health poll every 5 s, combined with the live socket | `src/hooks/useHealth.tsx`, `src/hooks/useServerLink.ts` |
| Themes: what there is, which one is on, the choice under System (see "Themes") | `../shared/themes.ts`, `src/hooks/useTheme.ts`, `src/components/ThemeSetting.tsx`, `src/styles/themes.css`, `quiet.css`, `plain.css` |
| Calm mode | `src/hooks/useFx.tsx` |
| Zen mode: the rules (unit-tested), the switch, the list, the look (see "Zen mode") | `src/lib/zen.ts`, `src/hooks/useZen.ts`, `src/components/zen/`, `src/styles/zen.css`, its themes `src/styles/zen-themes.css` |
| The weather over the city (auto by night, or the person's choice) | `src/hooks/useWeather.ts`, `src/components/city/weather.ts` |
| The style guide on the SYSTEM page: tokens, components, the cast, motion samples | `src/components/styleguide/` |
| Sample sessions for the style guide only | `src/mock.ts` |
| Sprite sources (text grids), one file per character, one shared palette | `sprites/` |
| Sprite/icon builder | `scripts/build-sprites.ts` |
| Generated: the sheets (inlined in a stylesheet), their manifest, icons (favicon, apple-touch 180, the web manifest's 192 / 512 / 512 maskable, the notification badge; those of the other themes in a folder each) | `src/sprites.gen.css`, `src/sprites.gen.ts`, `public/icons/`, `public/favicon.ico` |
| Generated, for looking at only: the sheets as PNG files | `sprites/sheets/` |

The SYSTEM page in the app is the style guide: every token and component in one place, the
cast in every state, and motion samples you can replay.

## Routes

| Route | Desktop | Phone |
|---|---|---|
| `/` | dashboard: a card per session | same, one column |
| `/sessions` | list on the left, terminal on the right | the list |
| `/sessions/:id` | that session's terminal in the right pane | the terminal on the whole screen (no bars) |
| `/sessions/new` | the new-session dialog over the page it was opened from | the same as a full-screen sheet |
| `/agents` | each agent root with the tree of agents found in it (START on every row), ADD ROOT, context settings | same, one column; the tree's indent is capped |
| `/agents/view?path=<folder>` | one agent folder: START SESSION, how it launches, note, colour, hide; the cascade; the MCP servers it would get; its sessions | same, one column |
| `/agents/edit?path=<file>&agent=<folder>` | the editor, filling the content pane | the editor on the whole screen (no bars), pinned above the keyboard |
| `/archive` | every knowledge base (shared, per agent, stand-alone folders), and a search across all of them | same, one column |
| `/archive/<source>` | the documents of one knowledge base on the left; its front page (index.md / README.md) or "recently changed" on the right | the document list |
| `/archive/<source>/<path>` | the list on the left, that document on the right | the document on the whole screen (no bars): back, title, EDIT, ⋯ |
| `/archive/edit/<source>/<path>` | the editor filling the content pane, with the rendered preview beside it (markdown) | the editor on the whole screen, pinned above the keyboard; PREVIEW swaps it for the rendered text |
| `/system` | settings, signals (what to be told, notifications, sound, push devices), agent hooks, accounts, usage, profiles, style guide | same |

## The sidebar

On desktop (900px and up) the sidebar folds to a rail of icons, with the button at its foot or
Cmd+B, and stays that way on this device (`tdz.nav.collapsed` in `lib/devicePrefs.ts`). The
phone's tab bar has nothing to fold.

- `NavBar.tsx` sets `<html data-nav="rail">` and `tokens.css` gives `--sidebar-w` its width
  there. It has to be on `<html>`: `estimate.ts` reads the token from it.
- **The width changes in one step, without a transition.** Every width on the way would be another
  size for the terminal, and each resize makes the agent repaint everything.
- In the rail a page's label is its tooltip and still its name for a screen reader.
- **The app's shortcuts are Cmd, never Ctrl**, which belongs to the terminal (Ctrl+B is tmux's prefix).
  `useCommandKey(key, run)` in `lib/shortcuts.ts` catches them at the window before the
  terminal sees them, so they work while it has the focus and send nothing to it. They run once
  per press, however long the key is held.

## Usage

How much of the Claude Code and Codex limits is used. What the server asks and when is in
`../shared/api.ts` ("Usage"); the whole list arrives on `/ws/events` after every change.

- The server lists only the CLIs to show: those in use or with an added account, unless the System page says always or never
  (`UsageSettings`). With an empty list none of the places below is there.

- **Desktop**: a row per account at the foot of the sidebar (`UsageWidget`), a mark and a number in the
  rail. A click opens the panel over the page beside the sidebar. It is positioned, so it
  resizes nothing; Esc, a click elsewhere or its button closes it and the focus goes back.
- **Phone**: the top strip shows a mark and percent per account (`UsageStrip`); with more than two, per CLI, for its fullest account. Where
  it is there, the clock gives way to it below 480px. A tap opens a sheet from the bottom (`UsageSheet`), closed by a swipe down,
  a tap beside it or its button. A session has no strip: the same line is in its "..." menu, and from
  80 percent the session's own account has its number inside that menu's button, where it moves nothing.
- One limit stands for an account: the one the CLI marks as active, else the fullest that has not reset.
  Names and order are the CLI's; nothing here knows about "5 hours" or "weekly".
- A number that is not known is a dash and a dotted bar, never 0. The same goes for a limit whose reset time has
  passed. After 20 minutes a reading is dimmed and says its age.
- The number has a fixed width and the words beside it have a slot, so a change moves nothing.
- With the stand-in agents on, it says that the numbers are made up. To see a state, write its word into
  the stand-ins' `usage` file (`../fake-agent/README.md`, "Usage") and press REFRESH.

## Accounts

What an account is and what the server does with it is in `../shared/api.ts` ("Accounts"). The list
arrives on `/ws/events`. **With one account per CLI none of this shows**, except for the ways to add one.

- `AddAccountDialog` is drawn once in `App.tsx` and opened with `showAddAccount` (usage panel and sheet,
  SYSTEM page), because the panel that asks for it closes. It ends in the sign-in's terminal.
- A sign-in is a session with `signIn`. `SessionView` puts `SignInGuide` above its terminal and, once it
  has ended, `SignInResult` in the place of the usual exit line. Leaving that deletes the session. How it
  went is read from the usage, not from the terminal.
- `useAccountChoice` is the choice at a start: the new-session dialog, an agent's launch picker and start dialog.
  It begins with what the agent keeps, then the profile, then (new-session dialog only) the one used last on
  this device (`tdz.new.account.<cli>`). Which CLI a command runs is `../shared/command.ts`, the server's rule too.
- `AgentTag` draws the account as a colored edge inside its own padding, so nothing moves; the name is in the hint. In a session's
  bar the account's own button says it instead. All names lie in one place there, so the button is as wide whichever is shown.
- `SwitchAccount.tsx` moves a running session ("Switching" in `../shared/api.ts`). Opened from the account's button in the
  session's bar or from the phone's menu, its dialog asks the server every 2 seconds what a switch would meet, since a turn may
  end meanwhile. All that follows is drawn from `session.switching`, so every page shows the same: a strip above the terminal
  (waiting, opened, failed; "opened" goes with the first message or after a minute), the SWITCHING veil in `TerminalPane`,
  and "Reopen on ..." in the exit banner. It never writes `tdz.new.account.<cli>`.
- The cascade and the MCP panel show the first account's folder, and say so where another one differs.

## Switching sessions from the keyboard

On the Sessions page (desktop) Cmd+Down opens the next live session and Cmd+Up the previous one,
in the order of the list and around its ends. Ended sessions and the rows under TMUX are skipped.
The terminal takes the focus and its row is scrolled into view. The router runs without React's
transitions (`main.tsx`), so the next key already goes to the new session. The keys show beside the
list's heading while the pointer or the focus is in the list, on devices that have a Cmd key.

- **The order stands while the presses follow each other.** `lib/sessionWalk.ts` keeps the order
  of the first press until ten seconds pass without another one, a session is opened some other
  way, or the list is put in another order. Sessions that start meanwhile come last.
- **Where Cmd with an arrow already means something it is left alone** (`arrowsTaken()` in
  `lib/shortcuts.ts`): in text fields, and while a dialog or a menu is open. xterm's own hidden
  text field does not count as one.
- `Sessions.tsx` listens, not the list, so it does not depend on the list being on screen.

## The ended sessions

On the Sessions page and the Zone they are one heading, the same as TMUX has, with how many there are and how
many failed; in zen mode one line, "3 ended, 1 failed". Folded until the
person opens it. One choice for all three, remembered on this device (`tdz.ended.open`). No ended session, no line.

- **Failed** is what `deriveDisplay` calls so: not one that was stopped, killed or lost.
- **The open session keeps its row** under the folded line, so one that ends while it is on screen stays where it can be found.
- **A detached session is not an ended one**: it runs on in tmux and may need the person. It stays listed after the live ones.

## Putting the sessions in order

A live session can be dragged up and down the Sessions list and zen mode's list, with a mouse or a pen;
there is no handle. Alt+Shift+Up and Down move the row that has the focus and say its new place to a
screen reader. `hooks/useReorder.ts` does both, for both lists.

- **The order is the server's**: `Session.place`, the higher the nearer the top. A new session gets the
  highest, a restarted one the place above the one it was made from, and nothing else changes it but a move.
- **A move is small** ("this one above that one", or below all), so it stays right when sessions start or
  end meanwhile or another tab moves one too. `showMove` in `stores/sessions.tsx` shows it until the
  server's list has it, and takes it back when it could not be stored.
- **While a row is dragged the list is drawn in the order it would get**, and that row is shifted to the
  pointer. In calm mode, and so in zen mode, the others take their places without a movement.
- **A click stays a click** up to five pixels. Escape puts the row back. Touch is left alone: there a drag scrolls.
- React moves rows in the page, which starts their CSS animations again. One that is to play once has to be
  gone afterwards, like `InkWipe.tsx` and the cards' entrance.

## The Agents pages and the editor

TDZ does not own the person's agent files. They keep them where they like (typically one
folder, `~/agents`, with an `AGENTS.md` that `CLAUDE.md` links to, shared skills, and a
sub-folder per agent); TDZ is pointed at such folders ("agent roots") and shows what is there.
The rules are in `../shared/api.ts` under "Agents and knowledge bases — discovered in place".
Folders and files are addressed by **absolute path in the query string**, so an address
survives a reload whatever characters the path has.

- **`/agents`** draws one block per root from the flat list of `GET /api/agents`
  (`buildAgentTrees` in `src/lib/agents.ts`): the root first, each agent under the nearest
  agent above it, with its path below the root on the row (cut in the middle when long; a tap
  shows all of it). Indent stops at three levels. Hidden agents are left out
  until SHOW HIDDEN (remembered in localStorage). START uses the launch saved for the folder;
  when none is saved, or the agent is usually started on a project, the start dialog asks first
  (`useStartAgent`, `StartAgentDialog`; see "Worktrees and tmux") and
  `POST /api/agents/sessions` remembers the answer. FORGET only unregisters the root.
  NEW AGENT shows the exact files it will create and sends exactly that
  (`instructionName`, `linkNames`), starting from the root's own arrangement (`rootHabit`); while
  the name is one the server would refuse, nothing is listed. Under each tree a line says how
  deep the search goes ("looks 5 levels deep · change", which opens the context settings).
- **The cascade** (`components/agents/Cascade.tsx`, `CascadeLevel.tsx`) is
  `AgentDetail.levels` as a chain, nearest first: THIS AGENT, each folder above (ROOT marked;
  a folder that adds nothing is one thin line, which opens into a card to add something
  there), then one card per CLI's global place — the CLI the agent starts with is marked, the
  others are drawn back. A line of chips above the chain repeats it in short and jumps to a
  level. One instructions document is shown under all its names, the real one first and links
  with an arrow ("AGENTS.md · CLAUDE.md →", `docNames`); each name opens the editor
  *through that name*, so the link stays a link and the file it leads to is what changes. A
  missing name can be added as a relative link (`POST /api/files/link`, target = the name in
  that folder). PEEK reads the first lines in place. Items with `editable: false` (links
  leading outside the folders TDZ looks after) are shown with the reason and no actions.
  A name that is a link to nothing (`ContextLevel.brokenLinks`) is shown as "CLAUDE.md →
  MISSING.md · broken link". When the agent starts with claude, codex or opencode, a line says
  which file names that CLI reads in a folder (`CLI_INSTRUCTION_NAMES`: best knowledge, hints
  only), and a document with none of those names is marked "not read by codex" next to the
  action that adds the missing name as a link (the action always says which way the link points).
  Nothing is claimed about skills folders.
  Skills: EDIT, COPY TO… (another level of this cascade, or another agent), DELETE (to the
  server's trash, after a confirmation that says which agents lose it), NEW SKILL — its dialog
  lists what will be created from `ContextLevel.newSkill` (the folder, and the links the server
  repeats from the root when it is the level's first skills folder) and sends that folder. A level's
  knowledge base opens in the Archive (`archiveSourcePath`).
- **MCP servers** (`components/agents/McpPanel.tsx`, `lib/mcp.ts`): under the cascade, what a
  session started in the folder would be connected to — `AgentDetail.mcp`, which the server
  reads from the CLIs' own configuration. One card per CLI, the agent's own first and the
  others drawn back (like the cascade's global levels); per server its name, how it is
  reached (STDIO / HTTP / SSE), the command line or address as the server sends it (secrets
  already removed), the **names** of the environment variables and headers it is given, and
  where it is defined (project / user / local, and the file — shown, not linked: TDZ does not
  edit these files). DISABLED and OVERRIDDEN (a nearer definition of the same name comes
  first in the server's list and wins) are marked and struck through; a file the server could
  not read is a warning with its reason, at the top of its CLI's card (what is listed under
  it may not be all). The cascade's trail ends in an "MCP · 3 servers" chip that jumps to the
  panel, and a row of the agents tree shows "3 MCP" (both `AgentSummary.mcpCount`).
- After any change the page asks the server again (the cascade, and `refresh()` in
  `src/stores/agents.tsx`) and draws what came back; nothing is guessed in the browser.
- **Changes made on disk show up by themselves.** While visible, `/agents` asks for the list and
  an agent's page for its cascade every 5 s (`useVisiblePoll`; nothing while the tab is hidden).
  An answer equal to the last one keeps the same objects, so nothing is redrawn: scroll
  position, opened levels, peeks and dialogs stay. An answer that was asked for before a change
  made from the page is dropped (it is older than what is on screen). The same poll is what
  brings an agent's page back after an outage; until then it says NO SIGNAL (or, when the server
  refuses the folder, the server's reason).
- **TDZ's own notes** about a folder (launch profile or command, note, colour, hidden) are
  edited in the header and saved with `PATCH /api/agents/meta`; they never touch the files.
- **CONTEXT SETTINGS** (folded away on `/agents`): instruction names, skills folders,
  knowledge-base folder names, scan depth and the CLIs' global locations; a draft until SAVE,
  RESET TO DEFAULTS fills in `DEFAULT_CONTEXT_SETTINGS`.
- **Old links.** While `GET /api/legacy-zone` answers with something, `/agents` shows a
  notice with PUT EVERYTHING BACK; the report (put back / removed / problems) stays on screen
  with the list of files edited inside the old folder, which the server no longer reports once
  the links are gone. A link the server could not undo (what it displaced is gone) is left in place
  and keeps the notice alive; its problem line offers "remove this link anyway" (a confirmation,
  then the same call with `removeAnyway: [that path]`). The reports of successive calls add up.
- **Starting from an agent elsewhere.** The new-session sheet's "From an agent" tiles
  (`AgentPicker`: grouped by root, a search box above eight) fill in the agent's folder and
  saved profile. Launching sends `CreateSessionInput.agentPath`; with another profile picked
  it is used for that one session; for an agent without a saved launch the pick is remembered
  (`POST /api/agents/sessions`). Typing another folder drops the agent. Sessions carry
  `agentPath`/`agentName`; `AgentName` shows the name in the agent's colour, linked to its page.

The editor (`src/components/editor/`) is CodeMirror 6 with the app's tokens as its theme
(`theme.ts`): markdown for `.md`, JSON for `.json`, plain text otherwise (`language.ts`);
16px on phones so iOS does not zoom; Ctrl/Cmd+S saves. `FileEditor` does not know where a file
comes from: the page gives it `load` and `save` (the Agents pages: `GET/PUT /api/files` with
the absolute path), and may add a column beside the editor and buttons to its bar. Its bar
shows the display path and, when the path is a link, "→" and the real file that will be
written. A file that does not exist yet (a 404) starts empty and is created by the first save,
sent with `expectedMtimeMs: 0`. A 409 means the file changed since it was opened: CHANGED ON
DISK with RELOAD (drop the edits) and OVERWRITE (save without the check). Line endings are kept
(`lineEndings.ts`): CodeMirror holds every line break as LF, so `FileEditor` compares and edits in
that form and puts CRLF back when the file was CRLF throughout — a CRLF file opens unmodified and
a save changes only the edited lines. A file that mixes endings (or has lone CRs) cannot be
written back byte for byte: it opens with a one-line notice and is saved with LF. The file
arriving in the editor is not an undo step (Ctrl+Z right after opening does nothing); a RELOAD
over unsaved edits is, so it can be taken back. Leaving with unsaved
edits is caught in three ways (`useUnsavedGuard.ts`): the browser's own question on reload or
close; a dialog of ours for any link in the app (clicks on links are intercepted at the
document while the file is dirty — the app's router has no blocker of its own); and the
browser's Back (the edge swipe on an iPhone), which cannot be refused: while there are edits
one extra history entry for the same address sits on top, so Back only pops that and the same
dialog asks — STAY puts the entry back, LEAVE goes back once more for real. The extra entry
exists only while there are edits (it is dropped on save), and leaving through the dialog puts
the destination in its place, so Back and Forward behave as on any other page. A file inside a skill folder gets the folder's file list (SKILL.md
first, then the rest; NEW FILE, and DELETE for the others); the list comes from the cascade
of the agent the editor was opened from (`agent=` in the address, also where BACK goes).
`EditorScreen` is the frame: the content pane on desktop, the whole screen pinned above the
keyboard on a phone. The editor pages are loaded on demand, like the terminal, because
CodeMirror is large.

## The Archive (knowledge bases)

A knowledge base is a folder of documents that TDZ found in place: the `kb` folder of an agent
root or of an agent folder, or a folder the person registered on its own ("Knowledge bases" in
`../shared/api.ts`). The files are never owned, moved or copied; the Archive reads and edits
them where they are. `<source>` in the addresses is the server's id for the folder (opaque;
never "edit", which is why the editor's address can start with that word).

- **Fresh without reloading.** The source list is asked for again every 10 s and the open
  knowledge base's file list every 4 s, only while the tab is visible (`useVisiblePoll`). Each
  file entry carries its modification time, so that one poll updates the tree, re-reads the open
  document when its file changed (quietly; a line under the text says so), reloads the HTML
  frame, and tells the editor: without unsaved edits it reloads, with edits it shows the same
  CHANGED ON DISK banner as a refused save (`diskMtimeMs` on `FileEditor`).
- **Markdown is treated as hostile** (agents paste in whatever they found). `markdown.ts`:
  marked renders it, DOMPurify keeps a fixed list of document tags and attributes (no script,
  iframe, form, style, SVG, event handlers), and then every address is resolved by
  `resolveLink` (`src/lib/kb.ts`): a relative link becomes an Archive address and is followed
  inside the app; a relative image is loaded from the raw URL `/kb/<source>/<path>`; a link
  elsewhere opens in a new tab with `rel="noopener noreferrer"`; an image elsewhere is shown as
  a link (the app never fetches from other hosts); `javascript:`, `data:`, `file:` and paths that
  leave the folder become plain text. Ids, names, classes and inline styles written in the
  document are dropped; the ids (heading anchors) and classes in the result are ours. Front
  matter is shown as a small header (title, tags, other one-line keys), not as text. Footnotes
  (`[^1]`, which marked does not read) come from a small extension (`footnotes.ts`, unit-tested)
  and go through the same sanitiser.
  Pages to try to break it with are in `../docs/fixtures/kb-hostile/`.
- **HTML documents are never put into the app's page.** They are shown in
  `<iframe sandbox="allow-scripts allow-popups allow-forms">` pointing at the raw URL, which
  the server also answers with a sandbox policy. The page's own scripts run, but it has no
  origin: no API (requests carry `Origin: null` and are refused), no storage, no access to the
  app's window, no navigating it away. OPEN RAW opens the same URL in a tab of its own. The frame
  gives the page a white canvas and the light colour scheme, as a tab would — otherwise a page
  without colours of its own (or a text file it links to) is white on white.
- **Reading comes first.** The text is set at a measure of about 75 characters
  (`MarkdownView.css`); on a wide window the sections are listed beside it. Tables wider than a
  phone scroll inside their own frame; code never wraps.
- **Search is in the address** (`?q=`), across all knowledge bases on `/archive` and inside one
  on its own pages: a reload or Back finds the results again, a hit opens its document with the
  words marked and the page at the first one, and the strip that says so ("marked: … clear")
  stays in view with the bar.
- **Data files** (.json, .yaml, .toml, .csv, .log — whatever the server calls "text") are shown
  as they are, without EDIT; images directly; anything else is a download.
- **The tab is named after the document** ("Deploy — Archive · TDZ"): a page calls
  `usePageTitle` (`src/hooks/usePageTitle.ts`) and App, the one writer of `document.title`,
  puts the section behind it. An open session does the same with what it is called.
- **Editing** is the app's one file editor (`components/editor/FileEditor.tsx`) given the
  document's load and save calls, a `preview` (the same renderer, fed the draft) and the polled
  modification time. Only .md, .html and .txt can be created or saved; a new document may start
  with a front-matter header (title, tags).
- **COPY PATH** copies the file's absolute path on the server machine, which is how an agent is
  pointed at a document. On a page without clipboard access (plain http on the private
  network) it falls back to the old copy command, then to a box to copy from by hand.
- **Delete** moves the file to TDZ's trash (the server's doing); rename/move does not rewrite
  links in other documents and says so.

## Worktrees and tmux

What the server does is in `../shared/api.ts` ("Worktrees", "tmux") and
`../docs/launch-pipeline.md`; this is how the app shows it.

- **A new worktree at launch.** Under the folder box of the new-session sheet, a folder inside
  a git repository gets one quiet row, "git · repo · branch · clean" (`GET /api/git/info`, asked
  a moment after the typing stops; `useGitInfo`). It opens to WORK IN A NEW WORKTREE: a branch
  name (suggested from the profile or agent and the day, "neon/dec02", stepping past names that
  could not be made), what it starts from (the repository's branches, `GET /api/git/branches`,
  asked once the choice is on), and the exact folder it will be made in — plus, for a sub-folder
  of the repository, where in it the session starts. The name is checked in place before the
  server is asked (`lib/git.ts`): plain ASCII letters, digits and . _ - / only, then git's own
  rules (`branchNameProblem`, as the server has them), and what cannot exist
  beside the branches that do (`branchClash`: the same name, "feature" beside "feature/login",
  "main/x" beside "main" — whatever the case of the letters); while the name is one git would
  not take, the folder preview shows "—". LAUNCH sends `CreateSessionInput.worktree`. Closed,
  the row says what was chosen. The state is `useWorktreeChoice`, the drawing `WorktreeChoice.tsx`.
- **A refused LAUNCH is told beside the button**, in the sheet's foot (it used to sit under the
  form, below the fold of a long sheet), and when a new worktree was asked for, its row opens
  and comes to the top of the sheet (`reveal`). A profile whose command names `{project}` cannot
  start a plain session — only an agent's run has a project — and says so under the tiles
  instead of being sent and refused.
- **An agent's project.** An agent always starts in its own folder (its context comes from
  there); a project is the folder it is told to work in: `TDZ_PROJECT`, and `{project}` in the
  command. START is still one tap for an agent with a saved launch and no project; otherwise
  the start dialog (`StartAgentDialog`, from `useStartAgent`) asks: the launch, once, when none
  is saved, and the project, filled in with the one used last (`AgentSummary.project`), with the
  same worktree choice. One line states the exact folder the agent will be told (with a new
  worktree: the same sub-folder inside it, as the server does). When the command does not name
  `{project}` the CLI is told nothing, so a profile of the same kind that does — the builtin
  "claude · project", `claude --add-dir {project}` — is offered in place (`projectProfileFor`;
  USE "…" INSTEAD; the dialog then says that TDZ remembers it for the agent); a command that
  names `{project}` makes the project NEEDED. The agent's page shows "works on …" with FORGET
  (`PATCH /api/agents/meta` `{ project: null }`) or START ON A PROJECT…; the new-session sheet
  has the same field folded under the "From an agent" tiles. `LaunchPicker` is now only "how
  to start" on the agent's page.
- **Marks.** `SessionMarks` draws where a session works: "on ~/code/…" for an agent started on
  a project (`Session.project`, cut in the middle; whole in the tooltip), a fork mark and the
  branch there (`Session.git`; cut at 22 characters), an amber dot for uncommitted changes, WT
  for a worktree, and TMUX with the tmux session's name (`Session.tmux`). On a card they get a
  line of their own, only on cards that have any. In the desktop terminal header the marks are
  also a menu button (SELECT TEXT FROM THE HISTORY for a session in tmux; WORKTREES OF THIS
  REPO; COPY `tmux attach -t tdz-…` for a session TDZ started inside tmux); the phone has the
  same items in its ⋯ menu. With marks to show,
  the header drops the folder, the size, the project and then the kind's tag as the pane narrows.
- **Worktrees of a repository** (`WorktreesDialog`): from a session's menu — the repository
  the session works in, its project's for an agent on a project — and from SYSTEM → Worktrees,
  which lists the repositories among the folders used lately (only those are asked about). Each
  row: branch, MAIN CHECKOUT / LOCKED / UNCOMMITTED CHANGES / live sessions, the folder, OPEN A
  SESSION HERE (the new-session sheet opened for that folder, its folder box brought into
  view: `cwd` in the route state, `useNewSessionLink`) and REMOVE. Removing asks first and is
  the server's call: a 409 (uncommitted changes, or sessions in it) is shown with the server's
  reason, and only then is REMOVE ANYWAY… offered — a second question, red under caution
  stripes, that says what will be lost, before `force=1` is sent. The main checkout has no
  REMOVE. Branches are never deleted. The list is read again every 5 s while the dialog is open.
- **What a session is called** (`../shared/session-name.ts`, used wherever one is named). The main
  line is a name the person typed; without one, the title the agent gives its terminal
  (`Session.title`; the server cleans it and drops one that says nothing new); without either, the
  name TDZ made up. Under a title the made-up name goes in small, on the line of the folder, so a row
  or card is as tall with a title as without: nothing moves when one comes or changes. In the header
  it is a second line within the same height. Emptying the name box takes a typed name away.
  A plain shell in tmux shows the folder it is in now (`Session.folder`), and its made-up name and
  branch follow; `Session.cwd` stays the one it was started in.
- **TMUX** (`TmuxSessions`): the tmux sessions on the server's machine (`GET /api/tmux`, every
  3 s while the page is visible; an unchanged answer redraws nothing), between TDZ's live
  sessions and the line of its ended ones, on the Sessions page and on the Zone (cards on desktop, rows on
  a phone). The heading folds the section to one line, remembered on the device
  (`tdz.tmux.folded`). Ordered by name like `tmux ls` — by activity the rows would trade places
  under the finger. ATTACH (the whole row, in the list) makes a TDZ session whose terminal is a
  tmux client and opens it; a tmux session that is a TDZ session already — one is attached to
  it, or it is the `tdz-…` session of one in the list — says OPEN and goes to THAT session
  (`tmuxView`, `TmuxRow.opens`). END asks ("ends the tmux session and everything running in
  it") before `POST /api/tmux/kill`. A `tdz-…` tmux session that is on screen anyway as a TDZ
  session is folded behind a "+ 1 TDZ session's own tmux session" line. The whole section is
  absent when the machine has no tmux or no tmux session; SYSTEM → tmux is where its absence is
  explained (the status line with the person's prefix key, and the switch START NEW SESSIONS
  IN TMUX: on unless the person turned it off; off, with the reason, while there is no tmux).
- **A TDZ session that is a tmux client.** Role "attach" (a window onto a tmux session that was
  there before): STOP reads DETACH everywhere (`stopWords` in `StopButton.tsx`) and needs no
  question; the server then drops the session from the list — the terminal view goes back to
  the list with a short notice that says whether the tmux session keeps running
  (`SessionView`). Role "launch" (TDZ started it inside tmux): the session IS the tmux session;
  when its client goes (someone detached it) the server attaches a new one to the same id and
  the terminal simply gets a fresh snapshot. Only when that fails does the session show the
  fallback state `detached` — `exited` without a code and a last line starting "detached —
  still running in tmux" (`DETACHED_LINE` in `lib/sessionState.ts`, the one place that wording
  is known): DETACHED · still running in tmux, steel with a broken edge, neither done nor
  failed, and the restart button reads RE-ATTACH. The agent in it is still running and still
  heard: what it says it needs (`Session.attention`, which the server keeps for a detached
  session) outranks "detached" on the card, in the header, the counts, the order and the
  notices (`liveAttention`, `deriveDisplay`) — the card then reads NEEDS YOU / YOUR TURN while
  its buttons stay those of a detached session (`isTmuxDetached`, not the display state,
  decides them). RE-ATTACH comes first, then VIEW, then DELETE, whose question says what it
  does not do: "still running in tmux — deleting only forgets it here". Its row in the TMUX
  list reads DETACHED and attaches again (`TmuxRow.detached`) instead of opening a page with
  nothing live on it. However a session comes back under its id — RE-ATTACH, that row, another
  device — `SessionView` sees it go from ended to running and makes its terminal anew (an
  ended terminal does not reconnect by itself). When the server finds the tmux session gone, the
  card is an ordinary ended one, and that ending is told like any other. A session TDZ started
  inside tmux that ended without a recoverable exit code is DONE ("exit code not known"), not
  "could not start".
- **STOP in the desktop terminal header asks first** (STOP? NO / YES), as on the cards: one
  stray click must not end an agent's work. DETACH does not ask: it ends nothing.
- **tmux keys on a phone.** In a terminal that is a tmux client the key bar's ··· tray gets a
  small group: the prefix key alone, scroll, previous / next / new window, and — for role
  "attach" only, since a launch-role session would be attached again at once — detach: one tap
  each, the prefix and the key sent together (`terminal/tmuxKeys.ts`, unit-tested on the
  bytes). "scroll" enters tmux's copy mode and then reads "q · leave"; the line under the tmux
  keys says how to move (drag, PgUp / PgDn) and how to leave; tapping the key again sends q.
  That line is always there, at one fixed height: the tray grows upwards, so a line that came
  and went moved the keys above it away from under the finger. The bar cannot see keys typed
  elsewhere, so that state is a reminder, not a fact (^C from the bar resets it).
- **One tap, one key.** The keys fire on the release of the touch; the mouse events a browser
  sends after a touch (mousedown, mouseup, click — aimed at whatever is under the finger by
  then) are that tap's echo. `keybar/pressGuard.ts` (pure, unit-tested) remembers the last
  handled press for the whole page: until a new press begins, and for at most 700 ms, such an
  event does nothing anywhere but on the pressed key — not on another key that slid under the
  finger, not on the terminal behind a tray that has just closed (`usePressEchoGuard`, mounted
  by the dock, swallows those in the capture phase). The prefix is the
  person's own (`TmuxStatus.prefix`, "C-a" and the like; Ctrl-b when unknown); a prefix the bar
  cannot send (a function key) gets no keys rather than wrong ones.

## Signals: the agent needs you

The server says when an agent is waiting for the person (`Session.attention`: a hook of the
CLI fired, or the host read a question off the screen; "Signals" in `../shared/api.ts`). The
app's part is to make that unmistakable without noise.

- **States** (`lib/sessionState.ts`, `components/sessionLook.ts`). `attention.kind`
  "needs-input" is NEEDS YOU, with the hook's message as a second line ("Claude needs your
  permission to use Bash"; "asking on its screen" when the knowledge comes from the screen
  and there are no words); "turn-done" is YOUR TURN. Both win over anything read off the
  clock and count how long they have stood once that is a minute ("NEEDS YOU 4m"). They do
  not move the session: a live one keeps its place in every list (`sortSessions`), so it is
  found where it was. "QUIET 4m — waiting for you?" is still there for agents that say nothing, drawn
  weaker. The Zone's header counts them ("2 NEED YOU", "1 YOUR TURN", "1 quiet"). The words
  are on the card (two lines), in the Sessions list's row (two lines, all of it in the
  tooltip) and, on desktop, in the terminal's header, where the session's labels step aside
  for them.
- **`SignalWatcher`** (mounted once in `App.tsx`; draws nothing) compares each session list
  with the one before (`signalEvents` in `lib/notify.ts`: one event per attention, told apart
  by its kind and the moment it began, and one when a live session ends) and, for the kinds
  chosen in `Settings.notify`:
  - writes the tab's title — it is the one writer of `document.title` — with the number of
    sessions that need you in front ("(2) TDZ // Sessions"), and puts a red dot on the tab's
    icon (`lib/favicon.ts`: the icon drawn on a canvas; the plain one is put back at zero);
  - shows a toast with GO ("migrate-db needs you — …") unless that session's terminal is
    the page on screen; it stays 12 s, gets the hook's words when they arrive after the
    screen saw the question, and leaves by itself when the session is answered or its
    terminal is opened by any route. A tap on a toast does what it offers (GO); the ✕ at its
    end, or a finger pushing it off sideways, takes it away. On a phone showing a terminal or
    an editor the toasts sit at the top, under the page's bar — the bottom there belongs to
    the keys, the message box and the agent's question (`Toaster.css`);
  - while the tab is hidden: a browser notification instead (NOTIFY ME, below; a click brings
    the tab forward and opens the session; taken down again when the session is answered),
    and what happened meanwhile and is still true is said as a toast on return;
  - plays a soft tick when the sound is on (`lib/tick.ts`: WebAudio, no file; browsers allow
    it only after the page was touched).
  The same attention is never announced twice: the last event said about each session is
  remembered (`unannounced`), so a question that leaves the list for a moment and returns,
  begun at the same moment, stays quiet. An "ended" is not said for a tmux window that was
  only detached, nor for a session the person stopped from this very browser.
  The words of notifications are `../shared/notices.ts`, which the server's push messages
  use too; both carry the tag `tdz-<session id>`, so a device that gets both shows one.
- **SYSTEM → Signals** (`components/signals/`): the three `Settings.notify` switches (one
  choice for every device); NOTIFY ME and SOUND for this browser (`lib/devicePrefs.ts`; each
  says why when it cannot be turned on — blocked in the browser, plain http, no such thing
  in this browser, or, on Android, only through push); and push. **SYSTEM → Agent hooks**: `Settings.hooks` for claude and codex,
  with what TDZ adds to the command line; opencode is a fixed line ("screen watching only").
- **Push** reaches a device with the tab closed. ENABLE PUSH asks for permission, registers
  `public/sw.js`, subscribes with the server's VAPID key (`GET /api/push`) and posts the
  subscription with a label ("iPhone · Safari", `deviceLabel`); the device's id is kept in
  localStorage so the list can mark THIS DEVICE. The list shows every device with when a
  message last got through and why the last attempt failed, SEND A TEST and REMOVE (removing
  this device also unsubscribes and unregisters the worker). What stands in a device's way
  is judged by `pushReadiness` (`lib/push.ts`, unit-tested): an iPhone or iPad in a browser
  tab is shown the steps instead of a dead button (https, Share → Add to Home Screen, open
  from the icon), plain http is named as the reason, a browser without web push is told so.
  A device with push on is not also sent the page's own notification.
- **The service worker** (`public/sw.js`, plain JavaScript, copied as it is) handles `push`
  (shows the notification from the JSON payload; anything unreadable is shown as text,
  because a silent push costs an iPhone its subscription) and `notificationclick` (focuses an
  open TDZ window and asks it to go to the url — the app navigates without a reload — or
  opens one). No fetch handler, no cache; `skipWaiting` and `clients.claim`, so a changed
  file takes over at once. It is registered only by ENABLE PUSH and runs under the server's
  `script-src 'self'`.
- **Installing.** `public/manifest.webmanifest` (standalone, ink colours, icons 180 / 192 /
  512 and a maskable 512) and the apple-touch-icon / apple-mobile-web-app tags in
  `index.html` are what Add to Home Screen uses; the icons come from `npm run sprites`. The server
  puts the chosen theme's colors and icons into both (see "Themes"). iOS keeps the icon it took:
  after another theme TDZ has to be added again, which the choice says in the installed app.

## The terminal

`src/components/terminal/`:

| File | What it does |
|---|---|
| `attach.ts` | Binds one xterm.js terminal to `/ws/term/:id`: snapshot, live output, input, reconnect, and who owns the size. No React. |
| `useAttachedTerminal.ts` | Puts a session's terminal into a component for as long as that is mounted: the one kept in the background, or a new one. |
| `keptTerminals.ts` | The terminals that stay attached in the background after their session left the screen: which ones, and how many. Unit-tested. |
| `scrollPlace.ts` | Finds the place someone had scrolled up to again when a snapshot has replaced the text. Unit-tested. |
| `SessionView.tsx` | Header + terminal + exit banner + the input bars under the terminal. |
| `useDirectTyping.ts` | Phones: whether a tap on the terminal raises the keyboard, and the key bar's switch for typing straight into it. |
| `SessionHeader.tsx`, `TerminalPane.tsx` | The bar above, and the screen area with its overlays (RECONNECTING, the last screen while it reconnects, size chip, not found, jump to latest). |
| `SessionDock.tsx` | The input bars: key bar and compose bar, and the sticky Ctrl they share. |
| `keybar/` | The key bar (`KeyBar.tsx`) and the press handling of its keys (`usePress.ts`: no focus stealing, hold to repeat, long press; `pressGuard.ts`: one tap fires one key, whatever is under the finger afterwards — unit-tested). |
| `keys.ts` | Key → bytes, as xterm sends them (cursor key mode, Ctrl forms), the Option and Cmd jumps, and the sticky Ctrl. Unit-tested. |
| `tmuxKeys.ts` | The tray's tmux keys → bytes: the person's prefix key, alone or followed by one key of tmux's default table. Unit-tested. |
| `compose/` | The compose bar; `sendPlan.ts` (what a message becomes on the wire) and `composeStore.ts` (drafts and history in localStorage) are unit-tested. |
| `dockPrefs.ts` | Which bars show, remembered per device class (phone: both; desktop: neither until switched on in the header). |
| `tmuxMouse.ts` | The mouse in a session in tmux: selecting in the browser, and what of it tmux still gets. |
| `screenSelect.ts` | What a drag, a double and a triple click select on a screen with panes, its text, and where that text went when the screen was drawn again. Unit-tested. |
| `clipboardOffer.ts` | Reads a text a program offers for the clipboard (OSC 52). Unit-tested. |
| `SelectSheet.tsx` | "Select text": the terminal's text as page text, for the phone's own selection and copy, and for tmux's history on a computer, with a Copy button of its own. |
| `selectText.ts` | Its text: terminal rows as whole lines, the word or line under a press, and that place again in the text tmux hands over. Unit-tested. |
| `theme.ts` | Reads the terminal colours and font from the design tokens. |
| `queries.ts` | Stops the browser terminal from answering terminal queries (the session host answers them, once). |
| `touchGestures.ts` | Finger scrolling (scrollback, or wheel reports / PgUp-PgDn for full-screen programs), pinch for the font size, and the long press; xterm.js 6 has none. Unit-tested on the long press. |
| `cursorInView.ts` | Keeps the cursor line visible while the keyboard or a grown compose box covers the terminal's lower part. |
| `estimate.ts` | Guesses the terminal size before it exists, so a new session starts at the right size. |

Things worth knowing before changing it:

- **One viewer sets the size, the others follow.** A terminal owns the size when it
  is the session's only viewer (on attach, or a second after the others have left),
  when the person presses TAKE OVER, or when the session already has exactly the
  size it would pick. It then fits itself to its box and tells the server. Any
  other terminal shows the size someone else chose, with the font shrunk until the
  whole screen fits, under a TAKE OVER bar. Typing does not claim the size. A resize
  makes agents repaint everything, so resizes are debounced and never sent when
  nothing would change. For the same reason the Sessions page does not open a
  session by itself when one appears; it only picks one when you arrive.
- **Going back to a session shows it at once.** The 8 terminals used last stay attached in the
  background (3 on a touch screen, where memory is short), also while another page is open;
  `keptTerminals.ts` lets the one unused the longest go first. Only the terminal is kept, not the
  view around it: the compose draft, Select text and the dock are made anew for each session. A
  session that ends in the background is let go, and loads when it is opened again.
- **A terminal in the background is no viewer and costs nothing.** The page tells the server
  ("background" and "front" in `../shared/api.ts`), which then does not count it and holds its
  output back, so a busy session does not slow down typing in another. Its element is out of the
  document, for which xterm pauses drawing. On "front" the server sends what was missed (up to
  256 KB) or a snapshot; until that is there the terminal shows its last screen, holds what is
  typed, and decides nothing about the size. Then the size rules above apply as on attach. An older
  server does not announce that it knows this, and the terminal is disposed as it leaves the screen.
- **A connection lost while nobody looked** (in the background; a phone asleep) is made again when
  the terminal is looked at, under its last screen with a RECONNECTING line (`TermState.stale`).
  Keys typed meanwhile are held for three seconds; after that the line says they were not sent.
  One lost before the person's eyes still says RECONNECTING over the whole terminal.
- **Every connection starts from a snapshot** and the server may send another at any
  time. The terminal is reset and the snapshot applied; output is only written on
  top of a snapshot of the same connection.
- **Output is decoded to text before it is written** (one streaming decoder per
  snapshot). xterm.js 6 drops some characters when fed raw bytes that split a
  character.
- **Shift+Enter is sent as Alt+Enter** (`NEW_LINE` in `keys.ts`). xterm.js sends the plain
  Enter for it, which submits; the agents and zsh read Alt+Enter as a line break.
- **Option and Cmd jump as in any Mac text** (`jumpOf` and `jumpSequence` in `keys.ts`), on
  devices with a Cmd key and with nothing to set up in the shell or tmux:

  | Key | Does | Sends |
  |---|---|---|
  | Option+Left, Option+Right | one word back, forward | Esc b, Esc f |
  | Cmd+Left, Cmd+Right | start, end of the line | ^A, ^E |
  | Option+Backspace | deletes the word before the cursor | Esc DEL |
  | Cmd+Backspace | deletes back to the start of the line (zsh: the whole line) | ^U |

  These are the bytes the agents, zsh and bash know from the start; zsh does not bind Home and
  End by itself. In a tmux client whose prefix is one of them (^A is a common one) that jump goes
  out as a cursor key instead (Home). So do the moves in vim, where ^A adds one to a number: it is
  recognized by the modes it sets (`inEditor` in `attach.ts`). tmux hides those, so vim inside
  tmux gets the bytes above, and there Cmd+Left does change a number. Option with a letter still types its special character
  (`macOptionIsMeta` stays off). The page always keeps Cmd+Left and Cmd+Right from the browser,
  which would go back or forward.
- **Selecting with the mouse in tmux works as in any terminal** (`tmuxMouse.ts`), with tmux's
  mouse mode on or off and nothing to set up. A drag selects, a double click takes a word, a
  triple click a line, Shift+click goes on to there; Cmd+C (Ctrl+Shift+C where there is no Cmd
  key; Ctrl+C is the program's) or COPY in the header copies. xterm's own selection is not used
  for this: it is off while a program tracks the mouse. tmux gets the wheel, and a click as a
  press and a release when the button comes up without having moved. With Option held (Alt
  elsewhere) it gets the drag, without the modifier: to resize a pane, or to select in tmux.
  - A selection stays in the pane it began in. tmux says where the panes are (GET
    `/api/tmux/layout`, asked as a selection begins); without an answer (an older server) it
    runs over the whole screen.
  - It goes with its text when tmux scrolls or draws that elsewhere. Text that has left the
    screen is still what is copied. Typing or a plain click ends it.
  - Blanks at the ends of lines are left out. A wrapped line is copied as one only in a pane as
    wide as the window: there tmux lets the terminal wrap, beside another pane it does not say.
  - tmux's history is not in the terminal, so a drag cannot go on past the screen. Held above the
    top of its pane it offers Select text instead, which has the history; that is also in the
    menu under the TMUX mark in the header.
  - Sessions not in tmux keep xterm's selection. A program there that tracks the mouse itself
    (opencode, vim) keeps its drags; Option selects all the same (Shift elsewhere). So it is
    with a tmux started by hand in a shell, of which TDZ does not know.
- **A program can put text on the clipboard, never read it** (OSC 52, `clipboardOffer.ts`): tmux
  does when something is copied in its copy mode. An offer is taken only in the terminal that is
  on screen with the focus, within a second of a key or a click there, once for each, up to
  about 1 MB, and a note says "Copied". What was missed in the background is never taken later,
  and a snapshot has none. Chrome and Firefox (for some seconds after a key or a click) let the
  page write then; Safari only in a click, so there the note has a COPY button.
- **Unicode 11 widths are switched on.** Without them emoji are one cell wide and
  every box an agent draws is crooked.
- On phones the terminal view is pinned to the visual viewport
  (`src/hooks/useVisualViewport.ts`) so it ends at the top of the on-screen keyboard.
- **The keyboard does not resize the terminal**, nor does the compose box growing to
  six lines. Either would make the agent repaint everything (claude and codex reprint the
  whole conversation) every time the keyboard goes up or down. The terminal keeps its size
  and its top slides out of view instead: `.term__mount` is taller than its box by
  `--term-overlap` and sits on the box's bottom edge, where the agents keep their input
  line; `cursorInView.ts` moves it down when the cursor is higher up. Only a real change
  of the screen (rotation, showing or hiding a bar, the font size) resizes the session.

### Input on a phone

- **Compose bar**: a normal text box (autocorrect on; "Aa" turns it and capitals off for
  commands). SEND types a short answer ("n", "y", "3": one word of up to 3 characters) as
  keys, the way a dialog expects it, and pastes anything else as one block (bracketed paste
  when the program asked for it, which all three agents do), then presses Enter 120 ms later;
  an empty box sends just Enter.
  Hold SEND to insert without Enter. On phones Enter in the box is a line break; with a
  mouse and keyboard Enter sends, Shift+Enter is a line break, Alt+Enter inserts without
  Enter, ↑/↓ in an empty box walk the history.
- **Dialog guard** (`agentIsAsking` in `../shared/asking.ts`, the same list of wordings the
  session host watches the screen with): with a question on the agent's screen an Enter would
  answer it (confirm the highlighted choice). So a pasted message is not sent while the
  bottom of the screen (the last 12 rows of text, from 12 rows above the cursor down) shows
  one of the three CLIs' questions ("The agent is asking something … SEND ANYWAY"; the notice
  goes by itself once the question has left the screen, however it was answered), and if one
  appears between the paste and its Enter, the Enter is held back ("Sent without Enter…").
  Short answers are never held. Only the CLIs' own wordings and a "(y/n)" ending a line are
  matched — a generic "numbered list" rule matched the agents' echo of numbered prompts. Add
  a wording (with a captured screen in `../shared/asking.fixtures.ts`; tested in
  `host/test/asking.test.ts`) when a question slips through. The notices take room in the dock above the compose box, never over the
  terminal's bottom rows, and do not resize the terminal (its top slides up instead).
- **Nothing is lost**: after a message the page sends a "mark" and the server answers
  "marked" once everything before it has reached the session (shared/api.ts). Only then
  does the message count as sent. Without that answer within 4 s, or if the connection
  drops first, it comes back into the box ("Not confirmed — it may not have arrived"), or
  into the history flagged "not sent" when the box already holds something new. It is never
  resent by itself. A late answer on the same connection (a stalled link that recovers)
  undoes that: the notice goes, the text leaves the box if it is still there unchanged, and
  the history records it as sent. Drafts and history are kept per session in localStorage (`tdz.compose`); a
  pick from the history keeps the draft it replaces (flagged "draft"); a restart takes
  both along.
- **Key bar**: Esc ↑ ↓ ⏎ Paste Ctrl Tab ← → ^C ⇧Tab / ^D, more in the ··· tray (PgUp PgDn Home
  End ⌫ Del, Select text; in a tmux client also tmux's own keys, see "Worktrees and tmux"). Keys fire on release (a drag scrolls the bar instead), never
  take the focus, and arrows and ⌫ repeat when held. Ctrl is sticky: it applies to the next
  key, from the bar, the compose box or the terminal; a double tap locks it.
- **Direct typing**: a tap on the terminal does not raise the keyboard (its text field
  gets `inputmode="none"`); the keyboard key in the bar does, and then typing goes straight
  into the terminal (an accent line under the screen) until the keyboard goes away.
- **Paste** (touch screens) puts the clipboard into the message box when that is showing, else
  into the program as a paste (`planPaste` in `sendPlan.ts`): in brackets when the program
  asked for them, with nothing in the text that could end the paste, and never with an Enter.
  Several lines are not sent to a program that did not ask for brackets: each would run. A tmux
  client asks for them always, whatever runs in the pane, so tmux itself is asked
  (`bracketedPaste` in GET `/api/tmux/pane`; a tmux too old to say counts as no). That is only
  known for sessions TDZ knows to be in tmux, not for a tmux started by hand inside a shell.
  The browser gives the clipboard only to an https page, and iOS shows its own Paste bubble
  first; without it a toast says why nothing was pasted.
- **Select text**: a long press on the terminal, SELECT TEXT in the session's menu (for a
  session in tmux also on a computer, under the TMUX mark), or the key in the ··· tray opens the terminal's text as page text (the first two also once the session
  has ended). A press shows the place that was pressed with its word selected (beside a word:
  the line). COPY copies the selection, or everything when nothing is selected, also where the
  phone shows no menu for a selection it did not make itself. A line the terminal wrapped is
  one line. A tmux client is on the alternate screen and has only the visible rows, so for a
  session in tmux the view opens with those at once and takes the pane's text with up to 5000
  lines of history (GET `/api/tmux/pane`) when it comes: never under a selection being
  made, and not when what was pressed is not in it (tmux's status line, another pane). Without
  an answer (an older server) it stays with what it has.
- **Gestures on the terminal**: drag to scroll; in full-screen programs a drag sends
  mouse-wheel reports when the program turned mouse tracking on, else PgUp/PgDn. Pinch
  changes the font size (the same setting as A−/A+). A finger held still for half a second
  opens Select text; one that moved, a second finger, or a finger that stops a glide does not.
- **Held sideways with the keyboard up** there may be a hundred pixels left between the
  browser's bars and the keyboard (Chrome on an iPhone). Then (`@media (max-height: 500px)`
  with `html[data-keyboard]`, in `SessionView.css`) the header goes and the dock becomes
  ONE row: the message box, one line high, so it is always on screen, with a strip of
  terminal above it. A switch at the row's left end puts the key bar in the box's place and
  back (`SessionDock.tsx`); the box keeps the focus meanwhile (it is only moved out of sight),
  so the keyboard stays up, and typing brings the box back. The ··· tray opens as one row.
  None of this resizes the terminal: the height of what went (header, key bar) is added to
  `--term-overlap`. Everything returns when the keyboard goes down.

## The look

This is the theme "original"; for the others see "Themes". Late-night print, not glowing screens (see
`../docs/design-direction.md`): warm ink blacks,
bone/paper text, reds and pinks as the identity, steel only as atmosphere, sodium amber for
"needs you". Colour is flat; nothing glows. Every value lives in `src/styles/tokens.css`,
and the SYSTEM page shows them all.

- **Type.** Anton (display: titles, the wordmark; caps, one weight, never bold), Barlow
  Condensed (labels: buttons, tabs, states, section titles), IBM Plex Sans Condensed
  (reading), JetBrains Mono (terminal, data), Dela Gothic One (big katakana).
- **Print details.** `Misprint` sets text in two plates with the red one slightly off
  register; `.hazard` is a strip of caution stripes; `.regmarks` puts registration
  marks in a box's corners; `--screentone` is a dot pattern in the element's `color`;
  `PageHead` is a page title with its katakana and catalogue number (TDZ-0n).
- **States** are told by colour, shape and word together: running ■ green, idle ■ steel,
  needs you ▲ amber (the agent said so: the strongest live look — an amber line round the
  card, a caution stripe along its top, the state stencilled in reverse, its words on a line
  of their own), your turn ▶ rose (it finished its turn: calm, nothing blinks), quiet △ a
  turned-down amber outline (only a guess from the silence, so weaker than both), dead ✕ red,
  offline □ grey. Red is for what went wrong by itself. How
  a session ended is read off its exit code and signal (`describeEnding` in
  `lib/sessionState.ts`, `endingLook` in `sessionLook.ts`): exit 0 is DONE; hang-up,
  Ctrl-C and terminate (what STOP sends; also exit 129/130/143) are STOPPED and look like
  done — grey, the character at rest; SIGKILL (or 137) is KILLED — the grey card with the
  red ✕ and the character down; any other code or signal is a failure, red. A plain
  shell never turns "quiet, waiting for you?": at its prompt it is idle ("IDLE 12m").
- **The cast.** A session's kind is told by a pixel character (`characters.ts`): claude
  → Kasa (a wide paper hat, a scarf in the wind), codex → Neji (a screen for a head, on
  one wheel), opencode → Akari (a paper lantern with one eye), a plain shell → Maimai (a
  snail), anything else → Zoneko, the house cat, who is also the app's mascot. Each has six
  animations: `starting` (played once when a session appears), `idle`, `working`,
  `waiting` (needs you), `done` (finished or stopped: at rest) and `dead` (failed, killed,
  lost). The terminal header shows the character as a still, so an open terminal costs
  nothing. The sheets are inlined in the stylesheet (`sprites.gen.css`), not fetched: the
  characters are there with the first paint and stay when the server cannot be reached.
- **Motion** is print and hand-drawn animation: held steps ("on twos", `--twos`, `steps()`)
  rather than smooth easing; things arrive by being wiped or printed into place. What moves,
  and where it lives:
  - pages: a stepped wipe behind a thin red edge (`effects.css`);
  - session cards and rows: staggered entrance (`.rise`); an **ink wipe** in the new state's
    colour when a session says it needs you, finishes its turn, ends, or moves again after
    you answered (`.inkwipe`, `worthWipe` in `sessionLook.ts` — never for the flicker between
    busy and idle, nor for the guess that a quiet one may be waiting); a deleted session is wiped off and the rest step into the gap
    (`useLingering` + `.is-leaving`, `useFlip`);
  - the terminal unfolds from the card or row that opened it (`lib/openFrom.ts`,
    `SessionView.css`), except one kept in the background, which is just there; it attaches and
    takes input at once, whatever the animation does;
  - buttons settle back into register when let go; a button whose action is still under
    way shows marching stripes (`<Button busy>`) instead of a spinner; dialogs are laid on
    and lifted off in decelerating steps, a sheet is fed up from the bottom edge on phones;
    toasts carry a fuse; the focus ring registers onto the control, red plate first;
  - loading is a block of screentone with a darker band passing (`.skeleton`); an empty
    list is an `EmptyState` (a character on a spot of screentone, a stencil title, a line).
- **The city** (`src/components/city/`): `skyline.ts` generates the buildings from a
  fixed seed, chunk by chunk, so the skyline never repeats and is the same every visit
  (unit-tested); `NightCity.ts` draws each layer once into an offscreen strip and only
  copies the strips and the few moving things per frame. It shows what the app is doing:
  **one small lamp on a rooftop per running session** (`lamps.ts`: green at work, bone when
  idle or merely quiet, amber and blinking when it says it needs you, rose when its turn is
  over; it flickers on when the session starts and out when it ends). Now and then an aircraft crosses the sky, a train passes behind
  the near buildings, cars pass on the highway; on about one night in four it rains
  (`weather.ts`; the SYSTEM page can fix the weather). It is drawn 12 times a second while
  something quick crosses it and 6 times otherwise, from a timer (not on every screen
  refresh); it sits at the top of the page and scrolls away with it; drawing stops while
  the tab is hidden, the city is scrolled out of sight, or the phone's full-screen
  terminal covers it. The horizon is the `--horizon` token (lower once the Zone hero is
  compact).
- **Names are the person's and can be any length.** A session, an agent folder, a skill,
  a document, a profile: wherever one is shown it is cut with an ellipsis on one line
  (cards, rows, headers, dialog titles, tiles — the flex parents have `min-width: 0`) or
  wrapped where there is room to read it (page titles, dialog text, menus:
  `overflow-wrap: anywhere`). Nothing may widen the page or push a control off it; try a
  hundred-character folder name at 320 px before calling a new component done.
- **Touch targets** are 44 px (`--tap`) under a finger. A small word that is a link
  (`AgentName`, an agent's name in the tree) gets there with padding that a negative margin
  takes back, so its row keeps its height; a name that is text in a line (a knowledge base's
  on its card) with padding alone, which moves nothing; chips grow under
  `(pointer: coarse), (max-width: 899px)`.
- **Times of day** are printed by `format.ts` (`formatClock`, `formatMoment`): 24-hour,
  like the top bar, never the browser locale's.
- **A phone held sideways** has about 390 px of height: the bars are thinner, page titles
  smaller, and the top bar scrolls away with the page (the tab bar stays; with no signal
  the top bar stays too). `@media (max-height: 480px) and (max-width: 899px)` everywhere.

## Themes

A theme is its colors and how much decoration there is ([design direction](../docs/design-direction.md),
with how to add one). `Settings.theme` is kept by the server, for all the person's devices.

- **No flash.** The server writes the theme into the page it serves (`server/src/theme-page.ts`):
  `<html data-theme="night-city" data-quiet>`, the bar color, the icons and the manifest. From there
  `showTheme` (`hooks/useTheme.ts`) changes it at once, also in other tabs and on other devices: the
  events socket tells them.
- **Original** is the components as they are written. `data-quiet` is the quiet style, the same for every quiet theme:
  tokens first (`tokens.css`: edges, capitals, spacing, weights), then `plain.css` (shared with zen mode) and `quiet.css`.
  Colors only ever stand in `themes.css`; those of Deep sea, Midnight, Forest and Slate in `zen-themes.css`, as zen mode
  has the same ones, and `themes.css` has what the app changes in them.
- **A component with an ornament** leaves it out itself: `useQuiet()` (a quiet theme), `usePlain()` (also
  in zen mode), `useWords()` for a label written in capitals. A colored edge is
  `var(--edge) solid var(--edge-c, <color>)`, capitals are `var(--caps)`.
- Quiet themes are always calm and the switch is hidden; the stored `tdz.fx` is left alone. Zen mode takes both attributes off.

## Calm mode

One attribute switches the motion: `<html data-fx="full">` or `"calm"`. Everything
listed under "Motion" above, the city's movement, the grain and the title card are written
under `[data-fx='full']` in the CSS (or check `useFx().calm` in code), so a new effect
only needs that selector to obey the switch. Calm keeps the city as a still frame (lamps
lit, rain standing). Status lights and the characters keep moving: they carry meaning. The
choice is stored in localStorage (`tdz.fx`); with nothing stored, the system's "reduce
motion" setting decides.

## Zen mode

Only the sessions, in a quiet look of its own: Cmd+. or 禅 at the foot of the sidebar, and 禅 at the
foot of the list leaves. Remembered on this device (`tdz.zen`), offered only with a mouse or trackpad.

- `<html data-zen="deep-sea">` swaps the tokens, the terminal's colors with them: the sizes and type in the
  last blocks of `tokens.css`, the colors in `styles/zen-themes.css` (four blocks are also themes of the app). `styles/plain.css` (shared with the quiet themes) and `styles/zen.css` hold what tokens cannot
  say. Dialogs, menus and the terminal are the same components; only the list is another one.
- **A new component needs a look in zen mode too**: tokens bring most of it, without capitals or
  letter-spacing. Red that means "wrong" is `--danger`; `--red` is the accent and takes the theme's color (sea green in Deep sea).
- **Five themes**, chosen on the SYSTEM page or in the terminal's "..." menu (`tdz.zen.theme`). With none
  chosen yet, zen mode opens with a picker (`ZenPicker.tsx`) that cannot be passed. A new one is a line in
  `ZEN_THEMES` (`lib/zen.ts`) and a block in `zen-themes.css`; a test checks that none lacks a color.
- **Every other page leads to the sessions** (`zenPlace`, used in `App.tsx`).
- **The switch never mounts the terminal anew.** The parts around it come and go; what holds it stays.
- It is always calm and has no sprites. The stored `tdz.fx` is left alone.

## The sprites, and how to redraw one

`sprites/` holds one file per character (`zoneko.ts`, `kasa.ts`, `neji.ts`,
`akari.ts`, `maimai.ts`), `palette.ts` (the inks they all share: the app's palette)
and `types.ts`. Every frame is 28x28 sprite pixels. Each character in a grid is a colour
from the palette; `.` is transparent.

A frame is written in one of two ways (both are plain text you edit by hand):

- a **full grid**: 28 rows of 28 characters (most of Zoneko);
- a **stack of cels**: small named grids (`cels`: a hat, a face, a scarf tail…) laid onto
  the frame at x, y, bottom to top — `['hat', 4, 5]`. The body is drawn once and only what
  moves is redrawn, the way an animator stacks sheets. Moving a part is changing a number.

To change the art:

1. Edit the grids (or a colour) in the character's file. Frames of one animation are
   listed in play order; `fps` sets the speed; `once: true` plays it once and holds the
   last frame (the arrival). Up to 8 frames each. Every character needs the same six
   animations: idle, working, waiting, dead, starting, done.
2. Run `npm run sprites`. It checks grid sizes, palette characters, that no cel sticks
   out of the frame and that none is left unused, then rewrites `src/sprites.gen.css` (the
   sheets, inlined), `src/sprites.gen.ts` (rows, frames, speeds), `sprites/sheets/*.png`
   (the same sheets as files, only for you to look at) and the icons (favicon, the Home Screen
   and manifest icons, the maskable one, the notification badge). The output depends
   on the sources alone.
3. Look at it: open `sprites/sheets/<name>.png`, or the SYSTEM page, which shows every
   character in every state.
4. Commit the sources and the generated files together (`npm test` fails when the
   manifest or the stylesheet does not match the sources).

Use one in the app with `<Sprite character={characterOf(session.agent)} state="idle"
scale={2} />` (`scale` is a whole number; `paused` holds it still). To add a
character: a file next to the others, its name in `SOURCES` in the build script, and a
line in `CAST` (`src/components/characters.ts`). Sprites are animated by one shared
clock (`spriteClock.ts`), not by CSS animations: do not add a `steps()` animation of
`background-position` to one.

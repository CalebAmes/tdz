# How a session's command is put together

Several features change what gets launched. They are applied in ONE place (server/src/sessions/) in this order, each step a small function from the feature's own module:

1. **Resolve** — profile / agent / explicit command → the command as the person wrote it, the folder, the agent kind, and which CLI it is (`claude` / `codex` / `opencode` from the command's first word, before any substitution). The account (server/src/accounts/): the one asked for, else the agent's, else the profile's, else the CLI's first; it is stored with the session, so a restart keeps it.
2. **Project and worktree** (server/src/git/) — for a plain session with `worktree`: create it, the folder becomes the matching sub-folder inside it. For an agent session with `project` (and maybe `worktree`): the folder stays the agent's folder; `TDZ_PROJECT` is set and `{project}` in the command becomes a reference to it — `"$TDZ_PROJECT"`, never the folder's own name (refused inside single quotes).
3. **Stand-ins** — with the fake-agents setting on, the first word is replaced by the stand-in's path.
4. **Hooks** (server/src/signals/inject.ts, pure except for files it writes into the session's data folder) — adds the CLI's launch-time hook arguments right after the first word and returns the environment for signalling:
   `hookLaunch({ cli, command, sessionId, sessionDir, token, serverUrl, enabled }) → { command, env }`
   env always has `TDZ_URL`, `TDZ_SESSION_ID`, `TDZ_SIGNAL_TOKEN`, `TDZ_SIGNAL` (the full command line to run the signal tool), hooks or not.
   For claude the hooks also report the id of its conversation, which changes with `/clear` and `/resume`; the last one is stored with the session.
5. **Shell** — the login-shell wrapper with the exec-when-simple rule. An added account's variables are exported as the first lines of its script: after the person's own shell files, and never given to tmux. The first account gets none.
   A sign-in (`claude auth login` in an account) takes the same path, without hooks and never in tmux.
6. **tmux** (server/src/tmux/) — with the tmux setting on (the default) and a tmux that can be used: the host's terminal runs `tmux new-session -A -s tdz-<id> "exec /bin/sh '<session directory>/tmux-run.sh'"` in the session's folder (tmux opens the session's later windows where its first client was started); the run script, in the session's own directory, enters the folder, sets the environment, runs step 5's command and records its exit status and last screen. tmux itself is given nothing but fixed text, that name and the run script's path (TDZ's own; a data folder with `#`, a line break or a name ending in `;` in its path is refused).

The host then runs it as before. Restart re-runs the pipeline from the stored original inputs (except: a role-"launch" session whose tmux session still exists is the same session again — it only gets a new tmux client — and an existing worktree is reused, never re-created).

## Opening it again in another account

"Switch account" (server/src/sessions/switching.ts) closes a running claude and sends the same session through the pipeline again:
the command as the person wrote it, rewritten by server/src/sessions/resume-command.ts to `--resume <id>` (its own resume, continue and first prompt
go, all other flags stay), with the other account's variables and CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1, so that Claude does not ask about the account. A command that is more than one plain `claude` call is refused. Each step
is stored before it is taken, so a server that restarts in the middle carries on from there. Inside tmux the pane is kept while claude
is closed, and the new command is started in it, so the tmux session, its other windows and its clients stay.

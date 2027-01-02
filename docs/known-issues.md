# Known issues

All small.

1. If the tmux session behind a detached card has ended and you press RE-ATTACH from that session's own page (with no list open), TDZ starts a brand-new session in the same folder instead of saying that the old one ended.
2. After renaming a TDZ tmux session (prefix-$), the name TDZ shows — and the "tmux attach -t …" copy action — catch up only when some page next shows the tmux list.
3. A session that leaves a read-only folder inside its own session data folder cannot be deleted from TDZ until that folder is made writable (the server answers "internal error").
4. With the stand-in agents, an agent whose tmux session is killed from outside settles as "DONE · code 0". This is not checked with the real CLIs.
5. A message sent in the second or two before a slowly starting agent has taken the terminal can arrive broken up.
6. Removed worktrees leave their branches; nothing in TDZ deletes branches.
7. Listing the worktrees of a repository with hundreds of worktrees is slow (several seconds): each one is checked for changes.
8. Phone key bar keys are 40×43 px (the only controls under 44 px).

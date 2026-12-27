# Agents and knowledge bases, discovered in place

## The idea
- The person's files stay where they are. TDZ is pointed at folders ("agent roots", e.g. `~/agents`), finds the instruction files and skills there and in the sub-folders, shows the cascade upward from each agent folder, edits files where they are, and starts sessions from those folders (the agent's folder is the working directory).
- TDZ keeps only metadata: which roots, and per agent folder the launch profile/command, a note, a color.
- No adopting, replacing or linking into `~/.claude`. The one link TDZ offers to make is the person's own convention: a missing `CLAUDE.md` next to an `AGENTS.md`, as a relative link — on request, never overwriting.
- Knowledge bases follow the same idea: a `kb` folder in the root and in any agent folder (name configurable), plus folders registered on their own; rendered, edited and searched in place, served raw in a sandbox.

The exact rules (vocabulary, the walk-up, what TDZ may touch, the API) are in `shared/api.ts` under "Agents and knowledge bases — discovered in place".

## A layout to test with (the expected case)
```
~/agents/                     a git repo, registered as an agent root
  AGENTS.md                   root instructions
  CLAUDE.md -> AGENTS.md      link
  skills/review/SKILL.md      root skills
  skills/deploy/SKILL.md (+ notes.md)
  .claude/skills -> ../skills (some people link the skills folder too)
  kb/                         root knowledge base: index.md, howto/deploy.md, report.html, img/diagram.png
  neon/                       an agent: AGENTS.md, CLAUDE.md -> AGENTS.md, skills/market/SKILL.md, kb/notes.md
  ramen/                      an agent with only AGENTS.md
  team/                       no instructions of its own
    sake/                     an agent two levels down: CLAUDE.md only (a real file)
  scratch/                    nothing agent-like: not an agent
~/.claude/CLAUDE.md, ~/.claude/skills/…   the CLI's own user-level context (shown as the "global" level)
```

---
title: Field manual
tags: [index, start-here]
---

# Field manual

Everything the agents and I have agreed on, in one place. Start with the
[deploy how-to](howto/deploy.md), or read the [weekly report](report.html).

## How this is organised

The root knowledge base is shared by **every** agent. Each agent keeps its own
notes next to its instructions — see *neon* for an example.

> Write it down where the next reader will look for it, not where you happened
> to be standing.

![The cascade, drawn](img/diagram.png)

### Conventions

- One topic per file; file names in `kebab-case`.
- Link with relative paths: `[deploy](howto/deploy.md)`.
- Put pictures in `img/`.

1. Draft
2. Review
3. Ship

## Status

| Area      | Owner | State      | Notes                                   |
|-----------|-------|------------|-----------------------------------------|
| Deploy    | neon  | green      | see [how-to](howto/deploy.md#rollback)  |
| Market    | neon  | amber      | waiting on the data feed                |
| Kitchen   | ramen | green      | —                                       |
| Brewery   | sake  | red        | fermentation tank three is offline again and nobody has looked at it since Tuesday |

## A longer example

```ts
// the walk-up rule, roughly
function cascade(dir: string, root: string): string[] {
  const levels = [dir];
  while (dir !== root) {
    dir = dirname(dir);
    levels.push(dir);
  }
  return levels;
}
```

Inline code like `npm run build` sits in the text. An external link:
[the Node.js docs](https://nodejs.org/docs/latest/api/). A missing one:
[not written yet](missing.md).

---

Last reviewed by a human: never.

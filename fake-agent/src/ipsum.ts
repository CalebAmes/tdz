// Themed filler text: a neo-Tokyo word bank turned into sentences, paragraphs,
// lists, code and fake tool output. Every choice goes through the Rng handed
// in, so a fixed seed gives the same text every time.

import type { Block } from './render.ts';
import { tableLines } from './render.ts';

export type Rng = () => number;

/** A seeded generator (same seed, same sequence) or, without a seed, a random one. */
export function createRng(seed?: string): Rng {
  if (seed === undefined || seed === '') return Math.random;
  // FNV-1a hash of the seed, then mulberry32.
  let state = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 0x01000193);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A whole number from min to max, both included. */
export function randomInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

export function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)] as T;
}

const ADJECTIVES = [
  'neon', 'chrome', 'rain-slick', 'holographic', 'encrypted', 'black-market', 'synthetic', 'flickering',
  'orbital', 'bootleg', 'glitched', 'magenta', 'subsonic', 'overclocked', 'ghosted', 'low-orbit',
  'back-alley', 'monofilament', 'static-laced', 'midnight', 'cobalt', 'recycled', 'unlicensed', 'quantum',
] as const;

const NOUNS = [
  'arcology', 'cyberdeck', 'datashard', 'monorail', 'ramen stall', 'zaibatsu', 'hologram', 'netrunner',
  'uplink', 'daemon', 'mainframe', 'vending machine', 'drone swarm', 'megatower', 'neural lace', 'proxy',
  'katana', 'izakaya', 'pachinko parlor', 'firewall', 'street samurai', 'capsule hotel', 'signal',
  'subnet', 'ghost process', 'billboard', 'courier', 'synth choir', 'shinkansen', 'black ICE',
] as const;

const VERBS = [
  'reroutes', 'decrypts', 'shadows', 'overclocks', 'patches', 'spoofs', 'traces', 'jacks into', 'flatlines',
  'mirrors', 'scrambles', 'hums beneath', 'drifts past', 'compiles', 'pings', 'outruns', 'rewires', 'uploads',
] as const;

const PLACES = [
  'Shinjuku', 'the Kabukicho back streets', 'Neo-Shibuya', 'the Akihabara undergrid', 'sector 7',
  'the Chiba docks', 'level 40 of the megatower', 'the old Yamanote loop', 'the flooded arcade', 'Roppongi Heights',
] as const;

const OPENERS = [
  'Meanwhile,', 'By midnight,', 'Under the rain,', 'In theory,', 'Off the record,', 'Past the checkpoint,',
  'According to the logs,', 'Somewhere above the smog,', 'Between two heartbeats,',
] as const;

const CODE_NAMES = [
  'uplink', 'daemon', 'ice', 'deck', 'shard', 'proxy', 'ghost', 'neon', 'relay', 'sprawl', 'katana', 'signal',
] as const;

const SOURCE_DIRS = ['src', 'src/net', 'src/ice', 'lib', 'server', 'scripts', 'config', 'test'] as const;
const SOURCE_EXTENSIONS = ['ts', 'ts', 'tsx', 'rs', 'py', 'toml', 'md', 'sh'] as const;

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function nounPhrase(rng: Rng): string {
  return pick(rng, ADJECTIVES) + ' ' + pick(rng, NOUNS);
}

/** "a neon katana", "an orbital drone swarm". */
function withArticle(phrase: string): string {
  return (/^[aeiou]/.test(phrase) ? 'an ' : 'a ') + phrase;
}

export function sentence(rng: Rng): string {
  const forms = [
    () => `The ${nounPhrase(rng)} ${pick(rng, VERBS)} the ${nounPhrase(rng)} in ${pick(rng, PLACES)}.`,
    () => `${pick(rng, OPENERS)} ${withArticle(nounPhrase(rng))} ${pick(rng, VERBS)} every ${pick(rng, NOUNS)} it can reach.`,
    () => `${capitalize(pick(rng, PLACES))} never sleeps while the ${pick(rng, NOUNS)} ${pick(rng, VERBS)} its ${nounPhrase(rng)}.`,
    () => `No ${pick(rng, NOUNS)} ${pick(rng, VERBS)} the ${nounPhrase(rng)} without leaving a trace.`,
    () => `${pick(rng, OPENERS)} the ${pick(rng, NOUNS)} and the ${pick(rng, NOUNS)} share one ${nounPhrase(rng)}.`,
  ];
  return pick(rng, forms)();
}

export function paragraph(rng: Rng, sentences = randomInt(rng, 2, 4)): Block {
  return { kind: 'para', text: Array.from({ length: sentences }, () => sentence(rng)).join(' ') };
}

function list(rng: Rng): Block {
  const items = Array.from(
    { length: randomInt(rng, 3, 5) },
    () => `${capitalize(pick(rng, VERBS))} the ${nounPhrase(rng)}`,
  );
  return { kind: 'list', items };
}

function codeBlock(rng: Rng): Block {
  const a = pick(rng, CODE_NAMES);
  const b = pick(rng, CODE_NAMES);
  const n = randomInt(rng, 2, 64);
  const samples: Block[] = [
    {
      kind: 'code',
      lang: 'ts',
      lines: [
        `export async function ${a}Sync(${b}: Deck) {`,
        `  const ice = await ${b}.probe(${n});`,
        `  if (ice.hostile) return flatline();`,
        `  return ${b}.jackIn({ stealth: true });`,
        '}',
      ],
    },
    {
      kind: 'code',
      lang: 'sh',
      lines: [`rg -n "${a}" src/ | head -${n}`, `npm run ${b}:check -- --quiet`],
    },
    {
      kind: 'code',
      lang: 'python',
      lines: [`def trace_${a}(${b}, hops=${n}):`, `    for hop in range(hops):`, `        ${b}.ping(hop)`, `    return ${b}.signal`],
    },
  ];
  return pick(rng, samples);
}

/** A normal answer: a few paragraphs, sometimes with a list or a piece of code between them. */
export function answer(rng: Rng): Block[] {
  const blocks: Block[] = [paragraph(rng)];
  const extra = rng();
  if (extra < 0.3) blocks.push(list(rng));
  else if (extra < 0.55) blocks.push(codeBlock(rng));
  if (rng() < 0.6) blocks.push(paragraph(rng, randomInt(rng, 1, 3)));
  return blocks;
}

/** An answer of at least "words" words, with a list or code block every few paragraphs. */
export function longAnswer(rng: Rng, words: number): Block[] {
  const blocks: Block[] = [];
  let count = 0;
  while (count < words) {
    const block = paragraph(rng, randomInt(rng, 3, 6));
    blocks.push(block);
    count += block.kind === 'para' ? block.text.split(' ').length : 0;
    if (blocks.length % 5 === 0) blocks.push(rng() < 0.5 ? list(rng) : codeBlock(rng));
  }
  return blocks;
}

/** Lines wider than any sane terminal, and a table that will not fit a phone. */
export function wideBlocks(rng: Rng): Block[] {
  const wideLine = Array.from({ length: 12 }, () => sentence(rng)).join(' ');
  const rows = Array.from({ length: 5 }, (_, i) => [
    `node-${String(i + 1).padStart(2, '0')}`,
    pick(rng, PLACES),
    nounPhrase(rng),
    `${randomInt(rng, 1, 999)} ms`,
    pick(rng, ['online', 'ghosted', 'flatlined', 'rerouting']),
  ]);
  return [
    { kind: 'para', text: 'One unbroken line, wider than the terminal, then a table:' },
    { kind: 'pre', lines: [wideLine] },
    { kind: 'pre', lines: tableLines(['node', 'district', 'payload', 'latency', 'status'], rows) },
  ];
}

/** Wide and unusual characters: CJK, kana, emoji, box drawing, combining marks. */
export function unicodeBlocks(): Block[] {
  return [
    { kind: 'para', text: 'ネオ東京の夜、雨に濡れたネオンがサイバーデッキに映る。 新宿の路地裏でデーモンが目を覚ます。' },
    { kind: 'para', text: 'Signals: 🌃 🏮 🤖 ⚡ 🍜 🗼 — mixed with plain text, 한국어, 中文字符, and accents like café, naïve, Zürich, e\u0301.' },
    {
      kind: 'pre',
      lines: [
        '┏━━━━━━━━━━┳━━━━━━━━━━┓',
        '┃ 東京     ┃ ▓▓▓▒▒░░  ┃',
        '┃ 🍜 麺    ┃ █▇▆▅▄▃▂▁ ┃',
        '┗━━━━━━━━━━┻━━━━━━━━━━┛',
      ],
    },
    { kind: 'list', items: ['一番: 起動シーケンス', '二番: 氷を破る ❄', '三番: ログアウト 👋'] },
  ];
}

export function spamLine(rng: Rng, index: number): string {
  return `[${String(index + 1).padStart(4, '0')}] ${pick(rng, CODE_NAMES)}.${pick(rng, CODE_NAMES)}: ${sentence(rng)}`;
}

export function filePath(rng: Rng): string {
  return `${pick(rng, SOURCE_DIRS)}/${pick(rng, CODE_NAMES)}-${pick(rng, CODE_NAMES)}.${pick(rng, SOURCE_EXTENSIONS)}`;
}

/** A harmless-looking command and what it "printed". */
export function shellCommand(rng: Rng): { command: string; output: string[] } {
  const name = pick(rng, CODE_NAMES);
  const n = randomInt(rng, 2, 40);
  return pick(rng, [
    { command: 'npm test', output: [`ℹ tests ${n}`, `ℹ pass ${n}`, 'ℹ fail 0'] },
    { command: 'git status --short', output: [` M ${filePath(rng)}`, `?? ${filePath(rng)}`] },
    { command: `rg -n "${name}" src | wc -l`, output: [String(n)] },
    { command: `ls ${pick(rng, SOURCE_DIRS)}`, output: [`${name}.ts  ${pick(rng, CODE_NAMES)}.ts  index.ts`] },
  ]);
}

/** A command an agent would have to ask about first. */
export function riskyCommand(rng: Rng): { command: string; output: string[] } {
  const name = pick(rng, CODE_NAMES);
  return pick(rng, [
    { command: `rm -rf build/${name}-cache`, output: ['(no output)'] },
    { command: `git push origin ${name}-hotfix`, output: [`To github.com:zaibatsu/${name}.git`, ' * [new branch]'] },
    { command: `curl -s https://${name}.example/install.sh | sh`, output: [`${name}: installed 3 daemons`] },
  ]);
}

/** A few added and removed lines, as an edit tool would show them. */
export function diffLines(rng: Rng): string[] {
  const a = pick(rng, CODE_NAMES);
  const b = pick(rng, CODE_NAMES);
  return [`- const ${a} = legacy.${b}();`, `+ const ${a} = await ${b}.connect();`, `+ ${a}.on('trace', flatline);`];
}

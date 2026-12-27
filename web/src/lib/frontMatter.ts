// Front matter: the "---" block of "key: value" lines some markdown files start with. The Archive
// shows it as a small header (title, tags, the other facts) instead of printing it as text.
// Only the simple subset people and agents actually write is read — one-line values and flat
// lists. Anything richer is kept as the text that was written, never guessed at.

export type FrontMatter = {
  title: string | null;
  tags: string[];
  /** Every other key with a one-line value, in the order written. */
  other: { key: string; value: string }[];
};

export type SplitDocument = {
  /** Null when the text has no (well-formed) front matter. */
  meta: FrontMatter | null;
  /** The text after the block (the whole text when there is none). */
  body: string;
};

const KEY_LINE = /^([A-Za-z_][\w .-]*?)\s*:\s*(.*)$/;
const LIST_ITEM = /^\s*-\s+(.*)$/;

/** "  'a b'  " → "a b": a scalar without its quotes. */
function scalar(text: string): string {
  const t = text.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    if (t.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(t);
        if (typeof parsed === 'string') return parsed;
      } catch {
        // not JSON-style escaping: fall through to plain unquoting
      }
    }
    return t.slice(1, -1);
  }
  return t;
}

/** "[a, 'b c']" or "a, b" → ["a", "b c"]. */
function inlineList(text: string): string[] {
  const t = text.trim();
  const inner = t.startsWith('[') && t.endsWith(']') ? t.slice(1, -1) : t;
  return inner
    .split(',')
    .map(scalar)
    .filter((item) => item !== '');
}

function parseBlock(lines: string[]): FrontMatter {
  const meta: FrontMatter = { title: null, tags: [], other: [] };
  for (let i = 0; i < lines.length; i++) {
    const match = KEY_LINE.exec(lines[i] ?? '');
    if (!match) continue; // comments, blank lines, nested structures: not ours to show
    const key = (match[1] ?? '').trim();
    let value = match[2] ?? '';
    // a flat list on the following lines ("tags:" then "  - a")
    const items: string[] = [];
    if (value.trim() === '') {
      while (i + 1 < lines.length) {
        const item = LIST_ITEM.exec(lines[i + 1] ?? '');
        if (!item) break;
        items.push(scalar(item[1] ?? ''));
        i++;
      }
      value = items.join(', ');
    }
    const lower = key.toLowerCase();
    if (lower === 'title') meta.title = scalar(value) || null;
    else if (lower === 'tags' || lower === 'tag' || lower === 'keywords') meta.tags = items.length > 0 ? items.filter(Boolean) : inlineList(value);
    else if (value.trim() !== '') meta.other.push({ key, value: items.length > 0 ? value : scalar(value) });
  }
  return meta;
}

/** Splits a document into its front matter and the text after it. */
export function splitFrontMatter(text: string): SplitDocument {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const none: SplitDocument = { meta: null, body: text };
  // the opening fence must be the very first line
  const open = /^---[ \t]*\r?\n/.exec(source);
  if (!open) return none;
  const rest = source.slice(open[0].length);
  // the closing fence: a line of "---" (or YAML's "...") — without one this is just a rule followed by text
  const close = /(^|\r?\n)(---|\.\.\.)[ \t]*(\r?\n|$)/.exec(rest);
  if (!close) return none;
  const block = rest.slice(0, close.index);
  const body = rest.slice(close.index + close[0].length).replace(/^(\r?\n)+/, '');
  return { meta: parseBlock(block.split(/\r?\n/)), body };
}

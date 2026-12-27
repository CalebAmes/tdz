// The "---" block at the top of a markdown file, read for display only (a skill's description, a
// document's title and tags). Deliberately not a YAML parser: it understands "key: value", quoted
// values, "key: [a, b]", "- item" lists and folded text, and shrugs at everything else.

export type FrontMatter = {
  /** Simple values by lower-cased key. */
  values: Record<string, string>;
  /** List values by lower-cased key ("tags: [a, b]", or "- a" lines under the key). */
  lists: Record<string, string[]>;
  /** The text after the block (the whole text when there is no block). */
  body: string;
};

const MAX_LINES = 200;
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", '"': '"', "/": "/", "\\": "\\" };

/** A value as written → what it says: "double quoted" with its escapes, 'single quoted' with '' for a quote, or plain. */
function unquote(raw: string): string {
  const text = raw.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|.)/g, (whole, code: string) => (code.length === 5 ? String.fromCharCode(parseInt(code.slice(1), 16)) : (ESCAPES[code] ?? whole)));
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  return text;
}

/** Words YAML reads as something other than text when they stand alone. */
const NOT_PLAIN = /^(true|false|yes|no|on|off|null|y|n|~)$/i;

/**
 * A one-line value for a front-matter block, written so that any YAML reader gets the same text
 * back: plain when it is a simple word, otherwise double-quoted with escapes (a colon, a quote or
 * a "#" in a description would otherwise end the value early or break the block).
 */
export function frontMatterValue(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(line) && !NOT_PLAIN.test(line)) return line;
  return '"' + line.replace(/[\\"]/g, (char) => "\\" + char).replace(/[\u0000-\u001f\u007f]/g, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0")) + '"';
}

export function parseFrontMatter(text: string): FrontMatter {
  const out: FrontMatter = { values: {}, lists: {}, body: text };
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/, MAX_LINES + 2);
  if (lines[0]?.trim() !== "---") return out;
  const end = lines.findIndex((line, index) => index > 0 && (line.trim() === "---" || line.trim() === "..."));
  if (end < 0) return out; // never closed: not front matter, just a document that starts with a rule

  let key: string | null = null; // the key that indented lines and "- item" lines belong to
  for (const line of lines.slice(1, end)) {
    const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (pair) {
      key = pair[1]!.toLowerCase();
      const value = pair[2]!.trim();
      const inline = /^\[(.*)\]$/.exec(value);
      if (inline) out.lists[key] = inline[1]!.split(",").map(unquote).filter(Boolean);
      else if (value !== "" && !/^[>|][+-]?$/.test(value)) out.values[key] = unquote(value);
      continue;
    }
    if (key === null || line.trim() === "" || !/^\s/.test(line) && !line.startsWith("-")) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) (out.lists[key] ??= []).push(unquote(item[1]!));
    else if (!(key in out.lists)) out.values[key] = ((out.values[key] ?? "") + " " + line.trim()).trim(); // folded or continued text
  }
  let bodyStart = 0;
  for (let line = 0; line <= end; line++) {
    const newline = text.indexOf("\n", bodyStart);
    bodyStart = newline < 0 ? text.length : newline + 1;
  }
  out.body = text.slice(bodyStart);
  return out;
}

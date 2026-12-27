// What a knowledge-base document says, for listing and search: its title, its tags and its words
// as plain text. Markdown is only tidied (markers dropped, link targets dropped); HTML is
// stripped to what a reader would see.
//
// Everything here runs on the server's one thread, over files that agents (or anyone) wrote, so
// every step must take time in proportion to the text and no more: the strippers are single
// passes that never look back, not regular expressions that can retry from every "[" or "<" of
// a file made of nothing else. As a second belt only the first part of a large file is looked at.
import { basename, extname } from "node:path";
import type { KbDocKind } from "../../../shared/api.ts";
import { parseFrontMatter } from "../frontmatter.ts";

/** How much of a document is read for its text; the rest is not searched. */
export const MAX_TEXT_CHARS = 256 * 1024;
/** A title is looked for near the top only. */
const TITLE_WINDOW_CHARS = 64 * 1024;
const TITLE_MAX = 200;
const MAX_TAGS = 20;
const TAG_MAX = 40;

export type DocText = { title: string; tags: string[]; /** Plain text, white space collapsed. */ text: string };

/** Every run of white space becomes one space (a single space, the usual case, is left untouched rather than replaced by itself). */
const collapse = (text: string) => text.replace(/\s{2,}|[^\S ]/g, " ").trim();

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", copy: "©" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/**
 * "Where is the next `needle` at or after position n?" for positions that only ever grow. Each
 * stretch of the text is searched once — a miss is remembered for good, a hit until the caller has
 * moved past it — so any number of questions costs one pass over the text in total.
 */
function finder(text: string, needle: string): (from: number) => number {
  let next = -2; // -2: not looked yet; -1: none from here on
  return (from) => {
    if (next === -1 || (next >= from && next !== -2)) return next;
    next = text.indexOf(needle, from);
    return next;
  };
}

/** A table of character codes (below 128) for "is this one of these characters?" without a regular expression. */
function charTable(chars: string): (code: number) => boolean {
  const table = new Uint8Array(128);
  for (const char of chars) table[char.charCodeAt(0)] = 1;
  return (code) => code < 128 && table[code] === 1;
}
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** What can follow "<" in something that is a tag rather than a lone "less than". */
const isTagStart = charTable(LETTERS + "/!?");
const isNameChar = charTable(LETTERS + "0123456789-");
const isSpace = charTable(" \t\n\r\f\v");
/** Elements whose content is not part of what the page shows as its text. */
const RAW_ELEMENTS = ["script", "style", "template", "title"];

/** The text a browser would show for this HTML: no scripts, styles, comments or tags. One pass. */
export function htmlToText(html: string): string {
  const lower = html.toLowerCase();
  const nextGt = finder(html, ">");
  const nextCommentEnd = finder(html, "-->");
  const closers = new Map(RAW_ELEMENTS.map((name) => [name, finder(lower, "</" + name)]));
  const out: string[] = [];
  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf("<", at);
    if (lt < 0) break;
    if (lt > at) out.push(html.slice(at, lt));
    const after = html.charCodeAt(lt + 1); // NaN at the very end: no table has it
    if (after === 33 /* ! */ && html.startsWith("<!--", lt)) {
      const end = nextCommentEnd(lt + 4);
      if (end < 0) return collapse(decodeEntities(out.join(""))); // never closed: the rest is comment
      at = end + 3;
      continue;
    }
    const gt = isTagStart(after) ? nextGt(lt + 1) : -1;
    if (gt < 0) {
      out.push("<"); // not a tag, or no tag ever closes again: just a character
      at = lt + 1;
      continue;
    }
    out.push(" ");
    at = gt + 1;
    const raw = after === 115 /* s */ || after === 116 /* t */ || after === 83 || after === 84 ? RAW_ELEMENTS.find((name) => lower.startsWith(name, lt + 1) && !isNameChar(lower.charCodeAt(lt + 1 + name.length))) : undefined;
    if (raw) {
      const close = closers.get(raw)!(at);
      if (close < 0) return collapse(decodeEntities(out.join(""))); // never closed: the rest is script or style
      at = close; // its closing tag is an ordinary tag for the next round
    }
  }
  out.push(html.slice(at));
  return collapse(decodeEntities(out.join("")));
}

// What may be dropped from the start of a line, as often as it repeats ("> - # quoted list heading"): heading, quote and list marks.
const LINE_MARK = /[ \t]{0,3}(?:#{1,6}(?=[ \t])|>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))[ \t]*/y;
const FENCE = /[ \t]{0,3}(?:`{3,}|~{3,})/y;
/** The characters markdownToText has to look at one by one; everything between them is copied as it is. */
const isMarkup = charTable("\n<[!`*_~");
/** A line can only begin with a mark when it begins with one of these. */
const canStartLineMark = charTable(" \t#>`~-*+0123456789");

/** Markdown as readable text: the words stay, the markup mostly goes. One pass. */
export function markdownToText(markdown: string): string {
  const nextNewline = finder(markdown, "\n");
  const nextBracketEnd = finder(markdown, "]");
  const nextParenEnd = finder(markdown, ")");
  const nextGt = finder(markdown, ">");
  const nextCommentEnd = finder(markdown, "-->");
  const nextStar = finder(markdown, "*");
  const lineEnd = (from: number) => {
    const newline = nextNewline(from);
    return newline < 0 ? markdown.length : newline;
  };
  const out: string[] = [];
  let at = 0;
  let lineStart = true;
  /** Where the link being read ends: its text runs up to `textEnd`, and everything up to `resume` ("](address)") is dropped. */
  let link: { textEnd: number; resume: number } | null = null;
  /** A closing "*" of emphasis still to be dropped. */
  let closingStar = -1;

  while (at < markdown.length) {
    if (link && at >= link.textEnd) {
      at = link.resume;
      link = null;
      continue;
    }
    const code = markdown.charCodeAt(at);
    if (lineStart) {
      lineStart = false;
      if (!canStartLineMark(code)) continue;
      FENCE.lastIndex = at;
      if (FENCE.test(markdown)) {
        at = lineEnd(at); // the fence line goes; the code between the fences is worth finding
        continue;
      }
      for (let marks = 0; marks < 8; marks++) {
        LINE_MARK.lastIndex = at;
        if (!LINE_MARK.test(markdown)) break;
        at = LINE_MARK.lastIndex;
      }
      continue;
    }
    if (!isMarkup(code)) {
      // Ordinary characters are copied a stretch at a time, up to the next one that may mean something.
      const limit = link ? link.textEnd : markdown.length;
      let stop = at + 1;
      while (stop < limit && !isMarkup(markdown.charCodeAt(stop))) stop++;
      out.push(markdown.slice(at, stop));
      at = stop;
      continue;
    }
    if (closingStar >= 0 && at > closingStar) closingStar = -1; // it was inside something that was dropped
    const next = markdown.charCodeAt(at + 1);
    if (code === 10 /* \n */) {
      out.push("\n");
      lineStart = true;
      at++;
    } else if (code === 60 /* < */ && next === 33 && markdown.startsWith("<!--", at)) {
      const end = nextCommentEnd(at + 4);
      if (end < 0) break; // never closed: the rest is comment
      at = end + 3;
    } else if (code === 60 && isTagStart(next)) {
      const gt = nextGt(at + 1);
      if (gt < 0) {
        out.push("<"); // no tag ever closes again: just a character
        at++;
      } else {
        out.push(" ");
        at = gt + 1;
      }
    } else if ((code === 91 /* [ */ || (code === 33 /* ! */ && next === 91)) && !link) {
      // [words](address) and ![words](address): keep the words. Both brackets must close on this line.
      const open = code === 33 ? at + 1 : at;
      const end = lineEnd(open);
      const close = nextBracketEnd(open + 1);
      const paren = close >= 0 && close < end && markdown.charCodeAt(close + 1) === 40 /* ( */ ? nextParenEnd(close + 2) : -1;
      if (paren >= 0 && paren < end) {
        link = { textEnd: close, resume: paren + 1 };
        at = open + 1;
      } else {
        out.push(markdown[at]!);
        at++;
      }
    } else if (code === 96 /* ` */) {
      at++;
    } else if ((code === 42 /* * */ || code === 95 /* _ */ || code === 126 /* ~ */) && next === code) {
      at += 2; // strong and strike marks
    } else if (code === 42 && at === closingStar) {
      closingStar = -1;
      at++;
    } else if (code === 42) {
      // *emphasis*: dropped when it closes on this line around words (underscores are left alone: snake_case is more common than _emphasis_)
      const close = closingStar < 0 && !isSpace(next) ? nextStar(at + 1) : -1;
      if (close > at + 1 && close < lineEnd(at) && !isSpace(markdown.charCodeAt(close - 1)) && markdown.charCodeAt(close + 1) !== 42) closingStar = close;
      else out.push("*");
      at++;
    } else {
      out.push(markdown[at]!); // "<", "!", "[", "_" or "~" that is only itself
      at++;
    }
  }
  return collapse(decodeEntities(out.join("")));
}

function tagsOf(values: Record<string, string>, lists: Record<string, string[]>): string[] {
  const raw = lists.tags ?? (values.tags ? values.tags.split(",") : []);
  const tags = raw.map((tag) => collapse(tag).replace(/^#/, "").slice(0, TAG_MAX)).filter(Boolean);
  return [...new Set(tags)].slice(0, MAX_TAGS);
}

/** The file's name without its extension: the title of a document that gives none. */
const nameTitle = (path: string) => basename(path, extname(path)) || basename(path);

/** The first heading of a markdown text: "# Title" (any level), or a line underlined with "===". */
function markdownHeading(body: string): string {
  const lines = body.slice(0, TITLE_WINDOW_CHARS).split("\n", 400);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.slice(0, 1000);
    const mark = /^[ \t]{0,3}#{1,6}[ \t]+/.exec(line);
    if (mark) return markdownToText(line.slice(mark[0].length).replace(/[ \t#]+$/, ""));
    if (line.trim() !== "" && /^=+[ \t]*\r?$/.test(lines[index + 1]?.slice(0, 1000) ?? "")) return markdownToText(line);
  }
  return "";
}

/** What is between <name …> and </name> the first time the element occurs near the top, as text. */
function htmlElementText(html: string, name: string): string {
  const window = html.slice(0, TITLE_WINDOW_CHARS);
  const lower = window.toLowerCase();
  for (let open = lower.indexOf("<" + name); open >= 0; open = lower.indexOf("<" + name, open + 1)) {
    if (/[a-z0-9-]/.test(lower[open + 1 + name.length] ?? "")) continue; // <titlebar>, <h10>
    const start = lower.indexOf(">", open);
    const end = start < 0 ? -1 : lower.indexOf("</" + name, start);
    return end < 0 ? "" : htmlToText(window.slice(start + 1, end));
  }
  return "";
}

/**
 * Title, tags and text of a document. Title: the front matter's, else the first heading (markdown)
 * or <title> / first <h1> (HTML), else the file name. Of a very large document only the first
 * MAX_TEXT_CHARS are read.
 */
export function describeDocument(path: string, kind: KbDocKind, whole: string): DocText {
  const content = whole.length > MAX_TEXT_CHARS ? whole.slice(0, MAX_TEXT_CHARS) : whole;
  let title = "";
  let tags: string[] = [];
  let text: string;
  if (kind === "markdown") {
    const { values, lists, body } = parseFrontMatter(content);
    tags = tagsOf(values, lists);
    title = values.title ?? markdownHeading(body);
    text = markdownToText(body);
  } else if (kind === "html") {
    title = htmlElementText(content, "title") || htmlElementText(content, "h1");
    text = htmlToText(content);
  } else {
    text = collapse(content);
  }
  return { title: collapse(title).slice(0, TITLE_MAX) || nameTitle(path), tags, text };
}

// Markdown → HTML that is safe to put into the app's own page.
//
// A knowledge base is written by the person and by agents, and agents paste in whatever they
// found on the web. So the text is treated as hostile: marked turns it into HTML, DOMPurify
// keeps only a fixed list of document tags and attributes (no scripts, frames, forms, styles,
// event handlers, SVG), and then every address is rewritten here — nothing the document names
// is loaded or followed unless resolveLink says what it is:
//   links to other files of the knowledge base → the Archive's own pages,
//   images inside the knowledge base           → the server's sandboxed raw URL,
//   links elsewhere                            → a new tab, without opener or referrer,
//   images elsewhere                           → a link (the app never fetches from other hosts),
//   anything else (javascript:, file:, out of the folder) → plain text.
// Ids, names, classes and styles written in the document are dropped, so it cannot dress up as
// part of the app or shadow the page's own elements; the ids and classes in the result are ours.
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { archiveDocPath, rawUrl, resolveLink } from '../../lib/kb.ts';
import { findWords, markPieces } from '../../lib/marks.ts';
import { createSlugger } from '../../lib/slug.ts';
import { FOOTNOTE_REF_CLASS, FOOTNOTE_REF_HREF, footnoteExtension } from './footnotes.ts';
import type { Footnotes } from './footnotes.ts';

export type OutlineItem = { level: number; text: string; id: string };
export type RenderedMarkdown = { html: string; outline: OutlineItem[] };

export type RenderContext = {
  sourceId: string;
  /** The document's path inside the knowledge base: relative links start from its folder. */
  docPath: string;
  /** Lower-case words to mark in the text (a search the reader came from). */
  words?: readonly string[];
};

const marked = new Marked({ gfm: true, breaks: false, async: false });
const footnotes = footnoteExtension();
marked.use(footnotes.extension);
/** The class the list of notes carries through the sanitiser (classes of ours are put on afterwards). */
const NOTES_CLASS = 'kb-fnlist';
// our own instance: hooks or settings of anyone else's DOMPurify cannot weaken this one
const purify = DOMPurify(window);

const ALLOWED_TAGS = [
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em',
  'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'input', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q',
  's', 'samp', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'var', 'wbr',
];
// "class" only survives long enough to read a code block's language; "type"/"checked" only for task-list boxes
const ALLOWED_ATTR = ['href', 'src', 'alt', 'title', 'class', 'align', 'colspan', 'rowspan', 'start', 'reversed', 'type', 'checked', 'width', 'height', 'lang', 'dir', 'open', 'cite', 'datetime'];

const INLINE_IMAGE = /^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;
const CODE_LANGUAGE = /(?:^|\s)language-([a-z0-9+#._-]{1,24})(?:\s|$)/i;

/** Replaces an element by a <span> with the same children: what is left of a link that is not followed. */
function demote(el: Element, className: string, title: string): void {
  const span = el.ownerDocument.createElement('span');
  span.className = className;
  span.title = title;
  span.append(...el.childNodes);
  el.replaceWith(span);
}

function rewriteLinks(root: Element, ctx: RenderContext): void {
  for (const a of root.querySelectorAll('a')) {
    const href = a.getAttribute('href');
    if (href === null) {
      // the sanitiser already took its address away (javascript:, data:): say so, instead of text dressed as a link
      if (a.textContent.trim() !== '') demote(a, 'kbdoc__dead', 'Not a link TDZ follows');
      continue;
    }
    const target = resolveLink(ctx.docPath, href);
    switch (target.kind) {
      case 'doc':
        a.setAttribute('href', archiveDocPath(ctx.sourceId, target.path, { hash: target.hash }));
        a.setAttribute('data-kb-link', 'doc');
        break;
      case 'anchor':
        a.setAttribute('href', '#' + encodeURIComponent(target.hash));
        break;
      case 'external':
        a.setAttribute('href', target.url);
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        a.setAttribute('data-kb-link', 'external');
        break;
      case 'none':
        demote(a, 'kbdoc__dead', 'Not a link TDZ follows: ' + href.slice(0, 120));
        break;
    }
  }
}

function rewriteImages(root: Element, ctx: RenderContext): void {
  const doc = root.ownerDocument;
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '';
    const alt = img.getAttribute('alt') ?? '';
    if (INLINE_IMAGE.test(src)) continue;
    const target = resolveLink(ctx.docPath, src);
    if (target.kind === 'doc') {
      img.setAttribute('src', rawUrl(ctx.sourceId, target.path));
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
    } else if (target.kind === 'external') {
      // never fetched by the app (it would tell another host what is being read): offered as a link instead
      const a = doc.createElement('a');
      a.setAttribute('href', target.url);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      a.setAttribute('data-kb-link', 'external');
      a.className = 'kbdoc__offsite';
      a.textContent = 'image: ' + (alt || target.url);
      img.replaceWith(a);
    } else {
      const span = doc.createElement('span');
      span.className = 'kbdoc__dead';
      span.textContent = alt || 'image';
      img.replaceWith(span);
    }
  }
  // an image that is a paragraph of its own becomes a numbered figure with its alt text as the caption
  let n = 0;
  for (const img of root.querySelectorAll('p > img:only-child')) {
    const p = img.parentElement;
    if (!p || p.textContent.trim() !== '') continue;
    const figure = doc.createElement('figure');
    figure.className = 'kbdoc__fig';
    figure.append(img);
    const caption = doc.createElement('figcaption');
    const label = doc.createElement('span');
    label.textContent = 'Fig. ' + ++n;
    caption.append(label, img.getAttribute('alt') ? ' ' + img.getAttribute('alt') : '');
    figure.append(caption);
    p.replaceWith(figure);
  }
}

/** Ids for the headings (so "#rollback" works), a "#" link on each, and the outline. */
function anchorHeadings(root: Element): OutlineItem[] {
  const doc = root.ownerDocument;
  const slug = createSlugger();
  const outline: OutlineItem[] = [];
  for (const h of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const text = h.textContent.trim();
    const id = slug(text);
    h.id = id;
    outline.push({ level: Number(h.tagName.slice(1)), text, id });
    const a = doc.createElement('a');
    a.className = 'kbdoc__anchor';
    a.setAttribute('href', '#' + encodeURIComponent(id));
    a.setAttribute('aria-label', 'Link to this section');
    a.textContent = '#';
    h.append(a);
  }
  return outline;
}

/** Task-list boxes become drawn squares; any other form control goes. Wide tables get a scrolling frame. */
function tidyBlocks(root: Element): void {
  const doc = root.ownerDocument;
  for (const input of root.querySelectorAll('input')) {
    if (input.getAttribute('type') !== 'checkbox') {
      input.remove();
      continue;
    }
    const box = doc.createElement('span');
    box.className = 'kbdoc__check' + (input.hasAttribute('checked') ? ' is-checked' : '');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', input.hasAttribute('checked') ? 'done' : 'to do');
    input.closest('li')?.classList.add('kbdoc__task');
    input.replaceWith(box);
  }
  for (const table of root.querySelectorAll('table')) {
    const frame = doc.createElement('div');
    frame.className = 'kbdoc__scroll';
    table.replaceWith(frame);
    frame.append(table);
  }
}

/** The notes that were referred to, as a list to go under the text (and through the sanitiser with it). */
function notesHtml(found: Footnotes): string {
  const items = found.order.filter((label) => found.notes.has(label)).map((label) => '<li>' + found.notes.get(label) + '</li>');
  return items.length > 0 ? '<ol class="' + NOTES_CLASS + '">' + items.join('') + '</ol>' : '';
}

/**
 * Numbers the references in the order of the notes under the text and links the two both ways.
 * A reference without a note goes back to being the text that was written ("[^7]").
 */
function linkFootnotes(refs: Element[], list: Element | null, found: Footnotes): void {
  const numberOf = new Map(found.order.filter((label) => found.notes.has(label)).map((label, i) => [label, i + 1]));
  const seen = new Set<number>();
  for (const sup of refs) {
    const a = sup.querySelector('a');
    const href = a?.getAttribute('href') ?? '';
    const n = href.startsWith(FOOTNOTE_REF_HREF) ? numberOf.get(found.order[Number(href.slice(FOOTNOTE_REF_HREF.length)) - 1] ?? '') : undefined;
    if (!a || n === undefined) {
      sup.replaceWith(sup.textContent);
      continue;
    }
    a.textContent = String(n);
    a.setAttribute('href', '#fn-' + n);
    a.setAttribute('aria-label', 'Note ' + n);
    sup.className = 'kbdoc__fnref';
    // the way back from the note leads to where it is first referred to
    if (!seen.has(n)) sup.id = 'fnref-' + n;
    seen.add(n);
  }
  if (!list) return;
  list.className = 'kbdoc__notes';
  [...list.children].forEach((li, i) => {
    li.id = 'fn-' + (i + 1);
    const back = li.ownerDocument.createElement('a');
    back.className = 'kbdoc__fnback';
    back.setAttribute('href', '#fnref-' + (i + 1));
    back.setAttribute('aria-label', 'Back to the text');
    back.textContent = '↩';
    li.append(' ', back);
  });
}

/** Wraps every occurrence of the words in <mark>, in text only (never inside a tag or an attribute). */
function markWords(root: Element, words: readonly string[]): void {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  for (const text of texts) {
    const value = text.data;
    const found = findWords(value, words);
    if (found.length === 0) continue;
    const pieces = markPieces(value, found).map((piece) => {
      if (!piece.marked) return doc.createTextNode(piece.text);
      const mark = doc.createElement('mark');
      mark.textContent = piece.text;
      return mark;
    });
    text.replaceWith(...pieces);
  }
}

/** Renders the text of a markdown document (front matter already taken off). */
export function renderMarkdown(body: string, ctx: RenderContext): RenderedMarkdown {
  const found = footnotes.begin();
  const dirty = marked.parse(body, { async: false }) + notesHtml(found);
  const root = purify.sanitize(dirty, { ALLOWED_TAGS, ALLOWED_ATTR, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, RETURN_DOM: true });

  // what the footnote pass will need, found by the classes our own output carried through the sanitiser
  const noteRefs = [...root.querySelectorAll('sup.' + FOOTNOTE_REF_CLASS)];
  const noteList = root.lastElementChild?.matches('ol.' + NOTES_CLASS) ? root.lastElementChild : null;

  // read the one thing classes are kept for, then drop every class the document brought
  for (const code of root.querySelectorAll('pre > code[class]')) {
    const lang = CODE_LANGUAGE.exec(code.getAttribute('class') ?? '')?.[1];
    if (lang) code.parentElement?.setAttribute('data-lang', lang.toLowerCase());
  }
  for (const el of root.querySelectorAll('[class]')) el.removeAttribute('class');

  rewriteLinks(root, ctx);
  rewriteImages(root, ctx);
  tidyBlocks(root);
  linkFootnotes(noteRefs, noteList, found);
  if (ctx.words && ctx.words.length > 0) markWords(root, ctx.words);
  const outline = anchorHeadings(root);
  return { html: root.innerHTML, outline };
}

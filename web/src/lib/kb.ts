// Addresses and names in the Archive: where a knowledge base and a document live in the app
// (/archive/<source>/<path>), where the server hands out the file itself (/kb/<source>/<path>),
// what a link written inside a document points at, and which names a new document may have.
// Pure functions, no browser needed (unit-tested).
import type { KbDocKind } from '../../../shared/api.ts';

/** "a b/c#d.md" → "a%20b/c%23d.md": every segment escaped, the slashes kept. */
const encodePath = (relPath: string) => relPath.split('/').map(encodeURIComponent).join('/');

/** The page of one knowledge base: its document tree. `q` = a search inside it. */
export const archiveSourcePath = (sourceId: string, opts: { q?: string } = {}) => '/archive/' + encodeURIComponent(sourceId) + (opts.q ? '?q=' + encodeURIComponent(opts.q) : '');

/** The page of one document. `q` = words to highlight in it; `hash` = a heading to scroll to (without "#"). */
export function archiveDocPath(sourceId: string, relPath: string, opts: { q?: string; hash?: string } = {}): string {
  return archiveSourcePath(sourceId) + '/' + encodePath(relPath) + (opts.q ? '?q=' + encodeURIComponent(opts.q) : '') + (opts.hash ? '#' + encodeURIComponent(opts.hash) : '');
}

/** The editor for one document. ("edit" cannot be a knowledge base: the server's ids are 16 hex characters.) */
export const archiveEditPath = (sourceId: string, relPath: string) => '/archive/edit/' + encodeURIComponent(sourceId) + '/' + encodePath(relPath);

/** The file exactly as it is on disk, served sandboxed by the server (images, HTML pages, downloads). */
export const rawUrl = (sourceId: string, relPath: string) => '/kb/' + encodeURIComponent(sourceId) + '/' + encodePath(relPath);

/** The file's absolute path on the server machine — what gets pasted into an agent's prompt. */
export const absolutePath = (sourceDir: string, relPath: string) => sourceDir.replace(/\/+$/, '') + '/' + relPath;

/**
 * "a/./b/../c" → "a/c". Null when the path climbs out of the knowledge base, or is empty.
 * Back-slashes are not separators here: paths inside a knowledge base always use "/".
 */
export function normalizePath(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return out.length > 0 ? out.join('/') : null;
}

/** The document path named by the route's splat (already decoded by the router); null when there is none or it is not a clean path. */
export function docPathFromSplat(splat: string | undefined): string | null {
  if (!splat) return null;
  const clean = normalizePath(splat);
  // a splat that needed cleaning ("a//b", "a/../b") is not an address we hand out: treat it as unknown
  return clean !== null && clean === splat.replace(/\/+$/, '') ? clean : null;
}

export const dirOf = (relPath: string) => (relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '');
export const baseOf = (relPath: string) => relPath.slice(relPath.lastIndexOf('/') + 1);
/** Lower-case extension without the dot; "" when there is none (a leading dot is not an extension). */
export function extOf(relPath: string): string {
  const name = baseOf(relPath);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

const KIND_BY_EXT: Record<string, KbDocKind> = {
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  txt: 'text',
  // data and logs: shown as they are, never written by TDZ
  json: 'text',
  yaml: 'text',
  yml: 'text',
  toml: 'text',
  csv: 'text',
  log: 'text',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  avif: 'image',
};
/** What a file is, by its name alone — for a path the entry list does not (yet) know. The server's list has the last word. */
export const kindOfPath = (relPath: string): KbDocKind => KIND_BY_EXT[extOf(relPath)] ?? 'other';

/** What a link or an image address written inside a document points at. */
export type LinkTarget =
  /** another file of the same knowledge base (`hash` without "#", "" when none) */
  | { kind: 'doc'; path: string; hash: string }
  /** a heading of the document itself */
  | { kind: 'anchor'; hash: string }
  /** somewhere else on the network: opens in a new tab */
  | { kind: 'external'; url: string }
  /** nothing we will follow: another scheme (javascript:, file:, data:), or a path that leaves the knowledge base */
  | { kind: 'none' };

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const FOLLOWED_SCHEMES = /^(https?|mailto):/i;

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a stray "%": take it literally, as the file name may well contain one
  }
}

/**
 * Resolves `href` as written in the document at `docPath`. Relative paths are taken from the
 * document's folder; a leading "/" means the top of the knowledge base (the usual wiki reading —
 * never the server's root).
 */
export function resolveLink(docPath: string, href: string): LinkTarget {
  // browsers drop tabs and line breaks inside a URL before reading its scheme; do the same, or
  // "java\tscript:" would pass as a relative path
  const raw = href.replace(/[\t\n\r]/g, '').trim();
  if (raw === '') return { kind: 'none' };
  if (raw.startsWith('#')) return { kind: 'anchor', hash: decoded(raw.slice(1)) };
  if (raw.startsWith('//')) return { kind: 'external', url: 'https:' + raw };
  if (SCHEME.test(raw)) return FOLLOWED_SCHEMES.test(raw) ? { kind: 'external', url: raw } : { kind: 'none' };

  const hashAt = raw.indexOf('#');
  const hash = hashAt === -1 ? '' : decoded(raw.slice(hashAt + 1));
  const beforeHash = hashAt === -1 ? raw : raw.slice(0, hashAt);
  const queryAt = beforeHash.indexOf('?');
  const written = decoded(queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt));
  if (written === '') return hash ? { kind: 'anchor', hash } : { kind: 'none' };
  if (written.includes('\\') || written.includes('\0')) return { kind: 'none' };

  const folder = dirOf(docPath);
  const path = normalizePath(written.startsWith('/') ? written : folder === '' ? written : folder + '/' + written);
  return path === null ? { kind: 'none' } : { kind: 'doc', path, hash };
}

/** Extensions the server lets us create and save (PUT /api/kb/:id/doc). */
const WRITABLE_EXTENSIONS = ['md', 'html', 'txt'];
export const isWritable = (relPath: string) => WRITABLE_EXTENSIONS.includes(extOf(relPath));

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string };

/** Characters no file name gets from us: path tricks, and what Finder or a shell would choke on. */
const BAD_NAME_CHARS = /[\u0000-\u001f\u007f\\:*?"<>|]/;

function checkSegments(path: string): PathCheck {
  const parts = path.split('/');
  for (const part of parts) {
    if (part === '') return { ok: false, reason: 'A name is missing between two slashes.' };
    if (part === '.' || part === '..') return { ok: false, reason: 'No "." or ".." in the path: it must stay inside the knowledge base.' };
    if (part.startsWith('.')) return { ok: false, reason: 'Names starting with a dot are hidden files: pick another name.' };
    if (BAD_NAME_CHARS.test(part)) return { ok: false, reason: 'Not in a file name: \\ : * ? " < > |' };
    if (part !== part.trim()) return { ok: false, reason: 'No spaces at the start or end of a name.' };
    if (part.length > 120) return { ok: false, reason: 'That name is too long.' };
  }
  return { ok: true, path: parts.join('/') };
}

/**
 * The path of a new document from what was typed: in `folder` ("" = the top), ".md" added when
 * no extension was given. Typing "howto/deploy" creates the folder too.
 */
export function newDocPath(folder: string, typed: string): PathCheck {
  const name = typed.trim().replace(/^\/+/, '');
  if (name === '') return { ok: false, reason: 'Give it a name.' };
  if (name.endsWith('/')) return { ok: false, reason: 'That is a folder: add the document\'s name after the slash.' };
  const withExt = extOf(name) === '' ? name + '.md' : name;
  if (!isWritable(withExt)) return { ok: false, reason: 'Documents are .md, .html or .txt.' };
  return checkSegments(folder === '' ? withExt : folder + '/' + withExt);
}

/** Where a document may be moved to (a full path inside the same knowledge base). The extension is kept as typed. */
export function moveTargetPath(typed: string): PathCheck {
  const path = typed.trim().replace(/^\/+/, '');
  if (path === '') return { ok: false, reason: 'Give it a name.' };
  if (path.endsWith('/')) return { ok: false, reason: 'That is a folder: add the file name after the slash.' };
  return checkSegments(path);
}

/** "deploy-notes.md" → "Deploy notes": a title to start a new document with. */
export function titleFromName(relPath: string): string {
  const name = baseOf(relPath);
  const ext = extOf(name);
  const stem = (ext ? name.slice(0, -(ext.length + 1)) : name).replace(/[-_]+/g, ' ').trim();
  return stem === '' ? name : stem.charAt(0).toUpperCase() + stem.slice(1);
}

/** What a new document starts with. Markdown gets front matter (title, tags) when asked; HTML a minimal page; text nothing. */
export function newDocContent(relPath: string, opts: { title: string; tags: string[]; frontMatter: boolean }): string {
  const title = opts.title.trim() || titleFromName(relPath);
  switch (kindOfPath(relPath)) {
    case 'markdown': {
      // a quoted scalar, so a colon or a hash in the title cannot break the front matter
      const head = opts.frontMatter ? '---\ntitle: ' + JSON.stringify(title) + '\ntags: [' + opts.tags.join(', ') + ']\n---\n\n' : '';
      return head + '# ' + title + '\n\n';
    }
    case 'html': {
      const safe = title.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      return '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>' + safe + '</title>\n</head>\n<body>\n<h1>' + safe + '</h1>\n\n</body>\n</html>\n';
    }
    default:
      return '';
  }
}

/** "a, b  c,#d" → ["a", "b", "c", "d"]: tags as typed into one box; commas and brackets cannot be part of a tag. */
export function parseTags(typed: string): string[] {
  const tags = typed
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#/, '').replace(/[[\]"']/g, ''))
    .filter(Boolean);
  return [...new Set(tags)];
}

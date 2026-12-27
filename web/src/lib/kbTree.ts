// The document tree of a knowledge base. The server sends a flat list of files (KbEntry, with
// "/" paths); folders exist only as the paths' prefixes. This turns the list into folders and
// files in the order a reader expects. Pure (unit-tested).
import type { KbEntry } from '../../../shared/api.ts';

export type TreeFolder = {
  /** Folder name; "" for the top of the knowledge base. */
  name: string;
  /** Path from the top, no trailing slash; "" for the top. */
  path: string;
  folders: TreeFolder[];
  files: KbEntry[];
  /** Files in this folder and every folder below it. */
  total: number;
};

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** index.md / README.md are a folder's front page: they go first. */
const isFrontPage = (name: string) => /^(index|readme)\.[a-z]+$/i.test(name);

function compareFiles(a: KbEntry, b: KbEntry): number {
  const an = nameOf(a.path);
  const bn = nameOf(b.path);
  const front = Number(isFrontPage(bn)) - Number(isFrontPage(an));
  return front !== 0 ? front : collator.compare(an, bn);
}

function sortFolder(folder: TreeFolder): number {
  folder.folders.sort((a, b) => collator.compare(a.name, b.name));
  folder.files.sort(compareFiles);
  folder.total = folder.files.length;
  for (const sub of folder.folders) folder.total += sortFolder(sub);
  return folder.total;
}

/** Folders first (A–Z, "2" before "10"), then files with the front page first. */
export function buildTree(entries: readonly KbEntry[]): TreeFolder {
  const root: TreeFolder = { name: '', path: '', folders: [], files: [], total: 0 };
  const byPath = new Map<string, TreeFolder>([['', root]]);
  const folderAt = (path: string): TreeFolder => {
    const known = byPath.get(path);
    if (known) return known;
    const cut = path.lastIndexOf('/');
    const folder: TreeFolder = { name: path.slice(cut + 1), path, folders: [], files: [], total: 0 };
    folderAt(cut === -1 ? '' : path.slice(0, cut)).folders.push(folder);
    byPath.set(path, folder);
    return folder;
  };
  for (const entry of entries) {
    const cut = entry.path.lastIndexOf('/');
    folderAt(cut === -1 ? '' : entry.path.slice(0, cut)).files.push(entry);
  }
  sortFolder(root);
  return root;
}

/** "a/b/c.md" → ["a", "a/b"]: the folders that must be open for the file to be seen. */
export function foldersAbove(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** The document a knowledge base opens with, if it has one: index.md or README.md at the top. */
export function frontPageOf(entries: readonly KbEntry[]): KbEntry | undefined {
  return entries.filter((e) => !e.path.includes('/') && isFrontPage(e.path)).sort(compareFiles)[0];
}

import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import type { KbEntry } from '../../../../shared/api.ts';
import { archiveDocPath, baseOf } from '../../lib/kb.ts';
import { foldersAbove } from '../../lib/kbTree.ts';
import type { TreeFolder } from '../../lib/kbTree.ts';
import { DocIcon } from './DocIcon.tsx';
import './DocTree.css';

/** A knowledge base with no more files than this is shown with every folder open. */
const OPEN_ALL_UP_TO = 60;
/** Deeper folders are not indented further: a phone has no room for it. */
const MAX_INDENT = 5;

export type DocTreeProps = {
  sourceId: string;
  tree: TreeFolder;
  /** The document on screen, if any: highlighted, and its folders are open. */
  current: string | null;
};

/** The documents of a knowledge base as folders and files; folders open and close. */
export function DocTree({ sourceId, tree, current }: DocTreeProps) {
  // only what the person opened or closed by hand is remembered; everything else follows the defaults
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const aboveCurrent = new Set(current ? foldersAbove(current) : []);
  const isOpen = (path: string) => toggled.get(path) ?? (tree.total <= OPEN_ALL_UP_TO || aboveCurrent.has(path));
  const toggle = (path: string) => setToggled((old) => new Map(old).set(path, !isOpen(path)));

  // The open document's row is brought into view inside the list (a long tree, a document deep
  // down, a fresh load). Only the list moves — "nearest" leaves the page where it is when the row
  // can already be seen.
  const nav = useRef<HTMLElement>(null);
  const listed = tree.total > 0;
  useEffect(() => {
    nav.current?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest' });
  }, [current, listed]);

  const file = (entry: KbEntry, depth: number) => {
    const name = baseOf(entry.path);
    return (
      <li key={entry.path}>
        <Link
          to={archiveDocPath(sourceId, entry.path)}
          className={'kbtree__row kbtree__file' + (entry.path === current ? ' is-current' : '')}
          style={{ '--depth': Math.min(depth, MAX_INDENT) } as CSSProperties}
          aria-current={entry.path === current ? 'page' : undefined}
        >
          <DocIcon kind={entry.kind} />
          <span className="kbtree__text">
            <span className="kbtree__title">{entry.title || name}</span>
            {/* the file name too, when the title is something else: it is what links and agents use */}
            {entry.title !== '' && entry.title !== name && <span className="kbtree__name mono">{name}</span>}
          </span>
        </Link>
      </li>
    );
  };

  const folder = (node: TreeFolder, depth: number) => {
    const open = isOpen(node.path);
    return (
      <li key={node.path + '/'}>
        <button type="button" className="kbtree__row kbtree__folder" style={{ '--depth': Math.min(depth, MAX_INDENT) } as CSSProperties} aria-expanded={open} onClick={() => toggle(node.path)}>
          <DocIcon kind={open ? 'folder-open' : 'folder'} />
          <span className="kbtree__text">
            <span className="kbtree__title">{node.name}</span>
          </span>
          <span className="kbtree__count mono">{node.total}</span>
        </button>
        {open && <ul className="kbtree__list">{level(node, depth + 1)}</ul>}
      </li>
    );
  };

  const level = (node: TreeFolder, depth: number) => [...node.folders.map((f) => folder(f, depth)), ...node.files.map((f) => file(f, depth))];

  return (
    <nav className="kbtree" aria-label="Documents" ref={nav}>
      <ul className="kbtree__list">{level(tree, 0)}</ul>
    </nav>
  );
}

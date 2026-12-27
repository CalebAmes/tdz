import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { KbHit } from '../../../../shared/api.ts';
import { archiveDocPath, kindOfPath } from '../../lib/kb.ts';
import { markPieces } from '../../lib/marks.ts';
import { DocIcon } from './DocIcon.tsx';
import './HitList.css';

const hitPath = (hit: KbHit, query: string) => archiveDocPath(hit.sourceId, hit.path, { q: query });

/**
 * The keyboard side of a result list, for the search box above it: ↑/↓ walk the hits, Enter opens
 * the highlighted one (the first, until an arrow was pressed).
 */
export function useHitKeys(hits: readonly KbHit[] | null, query: string): { active: number; onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void } {
  const navigate = useNavigate();
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [hits]);
  const count = hits?.length ?? 0;

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (count === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => (i + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
    } else if (event.key === 'Enter') {
      const hit = hits?.[Math.min(active, count - 1)];
      if (!hit) return;
      event.preventDefault();
      navigate(hitPath(hit, query));
    }
  }
  return { active: Math.min(active, Math.max(0, count - 1)), onKeyDown };
}

export type HitListProps = {
  hits: readonly KbHit[];
  /** The query the hits answer: carried to the document, which marks its words. */
  query: string;
  /** The hit Enter would open. */
  active: number;
  /** Name the knowledge base on each hit (a search across all of them). */
  showSource?: boolean;
  /** The document on screen, if one of the hits is open beside the list. */
  openPath?: string | null;
};

/** Search results: title, where it is, and the text around the first match with the matches marked. */
export function HitList({ hits, query, active, showSource = false, openPath }: HitListProps) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <ol className="kbhits" ref={list} aria-label="Search results">
      {hits.map((hit, i) => (
        <li key={hit.sourceId + '/' + hit.path}>
          <Link to={hitPath(hit, query)} className={'kbhit' + (i === active ? ' is-active' : '') + (openPath === hit.path ? ' is-open' : '')}>
            <span className="kbhit__head">
              <DocIcon kind={kindOfPath(hit.path)} size={18} />
              <span className="kbhit__title">{hit.title}</span>
            </span>
            <span className="kbhit__where mono">
              {showSource && <span className="kbhit__source">{hit.sourceLabel}</span>}
              <span className="kbhit__path">{hit.path}</span>
            </span>
            {hit.snippet !== '' && (
              <span className="kbhit__snippet">
                {markPieces(hit.snippet, hit.marks).map((piece, n) => (piece.marked ? <mark key={n}>{piece.text}</mark> : piece.text))}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ol>
  );
}

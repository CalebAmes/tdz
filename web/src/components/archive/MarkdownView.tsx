import { useEffect, useMemo, useRef } from 'react';
import type { MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { splitFrontMatter } from '../../lib/frontMatter.ts';
import { renderMarkdown } from './markdown.ts';
import type { OutlineItem } from './markdown.ts';
// real italics for emphasis in running text (the app itself only loads the upright weights)
import '@fontsource/ibm-plex-sans-condensed/latin-400-italic.css';
import './MarkdownView.css';

export type MarkdownViewProps = {
  sourceId: string;
  /** The document's path inside the knowledge base. */
  docPath: string;
  /** The file's text, front matter included. */
  text: string;
  /** Lower-case words to mark (a search the reader came from). */
  words?: readonly string[];
  /** Show the list of sections beside the text on wide screens. */
  outline?: boolean;
};

/** Headings deeper than this are left out of the outline. */
const OUTLINE_DEPTH = 3;

/**
 * A markdown document, rendered for reading: the front matter as a small header, the text set
 * like a printed manual (MarkdownView.css), links between documents staying inside the Archive.
 * What goes into the page is built and made safe by renderMarkdown (markdown.ts).
 */
export function MarkdownView({ sourceId, docPath, text, words, outline = false }: MarkdownViewProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const article = useRef<HTMLDivElement>(null);
  const wordsKey = (words ?? []).join(' ');

  const { meta, rendered } = useMemo(() => {
    const doc = splitFrontMatter(text);
    return { meta: doc.meta, rendered: renderMarkdown(doc.body, { sourceId, docPath, words: wordsKey === '' ? [] : wordsKey.split(' ') }) };
  }, [text, sourceId, docPath, wordsKey]);

  // Where the reader asked to be: the heading named in the address, else the first marked word.
  useEffect(() => {
    const root = article.current;
    if (!root) return;
    const id = decodeHash(location.hash);
    const target = id !== '' ? root.querySelector('#' + CSS.escape(id)) : wordsKey !== '' ? root.querySelector('mark') : null;
    target?.scrollIntoView({ block: id !== '' ? 'start' : 'center' });
    // the text itself is left out on purpose: a quiet reload after a change on disk must not move the page
  }, [location.hash, docPath, wordsKey]);

  // Links the renderer pointed at the Archive's own pages are followed inside the app (no page
  // load); so are the ones to a heading of this document. Everything else is the browser's: a new tab.
  function onClick(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const a = (event.target as Element).closest('a');
    if (!a || !event.currentTarget.contains(a) || a.target === '_blank') return;
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      event.preventDefault();
      go(decodeHash(href));
    } else if (a.dataset['kbLink'] === 'doc') {
      event.preventDefault();
      navigate(href);
    }
  }

  /** To a heading of this document: the address gets the anchor (so it can be shared and Back returns), and the page moves even when the address already had it. */
  function go(id: string) {
    navigate({ search: location.search, hash: '#' + encodeURIComponent(id) });
    article.current?.querySelector('#' + CSS.escape(id))?.scrollIntoView({ block: 'start' });
  }

  const firstHeading = rendered.outline.find((item) => item.level === 1);
  const sections = rendered.outline.filter((item) => item.level <= OUTLINE_DEPTH);
  const facts = meta ? meta.other.slice(0, 8) : [];

  return (
    <div className={'kbmd' + (outline && sections.length > 2 ? ' kbmd--outlined' : '')}>
      <div className="kbmd__main">
        {meta && (meta.title !== null || meta.tags.length > 0 || facts.length > 0) && (
          <header className="kbmeta">
            {/* a title that the text does not print itself */}
            {meta.title !== null && firstHeading?.text !== meta.title && <p className={firstHeading ? 'kbmeta__kicker' : 'kbmeta__title'}>{meta.title}</p>}
            {meta.tags.length > 0 && (
              <ul className="kbmeta__tags" aria-label="Tags">
                {meta.tags.map((tag) => (
                  <li key={tag}>{tag}</li>
                ))}
              </ul>
            )}
            {facts.length > 0 && (
              <dl className="kbmeta__facts mono">
                {facts.map((fact) => (
                  <div key={fact.key}>
                    <dt>{fact.key}</dt>
                    <dd>{fact.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </header>
        )}
        {rendered.html.trim() === '' ? (
          <p className="kbmd__blank dim">This document is empty.</p>
        ) : (
          // safe by construction: see markdown.ts
          <div ref={article} className="kbdoc" onClick={onClick} dangerouslySetInnerHTML={{ __html: rendered.html }} />
        )}
      </div>
      {outline && sections.length > 2 && <Outline items={sections} onGo={go} />}
    </div>
  );
}

function decodeHash(hash: string): string {
  try {
    return decodeURIComponent(hash.replace(/^#/, ''));
  } catch {
    return '';
  }
}

/** The sections of the document, beside the text on wide screens. */
function Outline({ items, onGo }: { items: OutlineItem[]; onGo: (id: string) => void }) {
  return (
    <nav className="kboutline" aria-label="Sections">
      <p className="kboutline__title">Contents</p>
      <ol>
        {items.map((item) => (
          <li key={item.id} className={'kboutline__item kboutline__item--' + item.level}>
            <a
              href={'#' + encodeURIComponent(item.id)}
              onClick={(event) => {
                event.preventDefault();
                onGo(item.id);
              }}
            >
              {item.text}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

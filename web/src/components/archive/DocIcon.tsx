import type { KbDocKind } from '../../../../shared/api.ts';

// 24x24 line icons on the pixel grid, like the navigation's: a sheet with a folded corner, told apart by what is printed on it
const SHEET = 'M6 3h8l4 4v14H6zM14 3v4h4';
const PATHS: Record<KbDocKind | 'folder' | 'folder-open', string> = {
  markdown: SHEET + 'M9 12h6M9 15h6M9 18h3',
  html: SHEET + 'M11 12l-2 2.5 2 2.5M13 12l2 2.5-2 2.5',
  text: SHEET + 'M9 12h6M9 15h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15 9h1',
  other: SHEET + 'M12 11v5M12 18v1',
  folder: 'M3 6h7l2 2h9v11H3z',
  'folder-open': 'M3 19V6h7l2 2h7v3M3 19l3-8h16l-3 8z',
};

const LABELS: Record<KbDocKind, string> = { markdown: 'Markdown document', html: 'HTML page', text: 'Text file', image: 'Image', other: 'File' };
/** The short stamp for a kind: what is printed on tags and in the page's running head. */
export const KIND_STAMP: Record<KbDocKind, string> = { markdown: 'MD', html: 'HTML', text: 'TXT', image: 'IMG', other: 'FILE' };

export function DocIcon({ kind, size = 20 }: { kind: KbDocKind | 'folder' | 'folder-open'; size?: number }) {
  const label = kind === 'folder' || kind === 'folder-open' ? undefined : LABELS[kind];
  return (
    <svg className={'kbicon kbicon--' + kind} viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <path d={PATHS[kind]} />
    </svg>
  );
}

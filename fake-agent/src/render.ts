// The pieces an answer is made of, and how they turn into terminal lines or markdown.

import { chunkByWidth, padEnd, stringWidth, truncate, wrapText } from './term.ts';

export type Block =
  | { kind: 'para'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'code'; lang: string; lines: string[] }
  /** Lines shown exactly as they are, never wrapped (tables, over-wide lines, bulk output). */
  | { kind: 'pre'; lines: string[] };

export interface BlockTheme {
  /** Colour for a line of code. */
  code(line: string): string;
  /** Colour for the language label and the bullets of lists. */
  accent(text: string): string;
}

/** Lay a block out for a terminal "width" columns wide. */
export function renderBlock(block: Block, width: number, theme: BlockTheme): string[] {
  switch (block.kind) {
    case 'para':
      return wrapText(block.text, width);
    case 'list':
      return block.items.flatMap((item) =>
        wrapText(item, width - 2).map((line, i) => (i === 0 ? theme.accent('•') + ' ' : '  ') + line),
      );
    case 'code':
      return [
        theme.accent(block.lang),
        ...block.lines.flatMap((line) => chunkByWidth(line, width - 2)).map((line) => '  ' + theme.code(line)),
      ];
    case 'pre':
      return block.lines;
  }
}

export function blocksToMarkdown(blocks: Block[]): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case 'para':
          return block.text;
        case 'list':
          return block.items.map((item) => '- ' + item).join('\n');
        case 'code':
          return ['```' + block.lang, ...block.lines, '```'].join('\n');
        case 'pre':
          return block.lines.join('\n');
      }
    })
    .join('\n\n');
}

export function countWords(blocks: Block[]): number {
  return blocksToMarkdown(blocks).split(/\s+/).filter(Boolean).length;
}

/** How many words laid-out lines hold. */
export function wordsIn(lines: string[]): number {
  return lines.reduce((sum, line) => sum + line.split(' ').filter(Boolean).length, 0);
}

/** The first "words" words of laid-out lines: whole lines, then the line being written. */
export function revealWords(lines: string[], words: number): string[] {
  const shown: string[] = [];
  let left = words;
  for (const line of lines) {
    if (left <= 0) break;
    const tokens = line.split(' ');
    let end = 0;
    while (end < tokens.length && left > 0) if (tokens[end++] !== '') left--;
    shown.push(end === tokens.length ? line : tokens.slice(0, end).join(' ') + '\x1b[0m');
  }
  return shown;
}

/** "  term  explanation" lines, with long explanations wrapped and lined up under their start. */
export function definitionLines(pairs: readonly (readonly [string, string])[], width: number): string[] {
  const pad = Math.max(...pairs.map(([term]) => stringWidth(term)));
  return pairs.flatMap(([term, explanation]) =>
    wrapText(explanation, width - pad - 4).map((line, i) => '  ' + padEnd(i === 0 ? term : '', pad) + '  ' + line),
  );
}

/** A table drawn with box characters, as wide as its content needs. */
export function tableLines(header: string[], rows: string[][]): string[] {
  const widths = header.map((title, col) =>
    Math.max(stringWidth(title), ...rows.map((row) => stringWidth(row[col] ?? ''))),
  );
  const rule = (left: string, mid: string, right: string) =>
    left + widths.map((w) => '─'.repeat(w + 2)).join(mid) + right;
  const line = (cells: string[]) =>
    '│' + widths.map((w, col) => ' ' + padEnd(cells[col] ?? '', w) + ' ').join('│') + '│';
  return [rule('┌', '┬', '┐'), line(header), rule('├', '┼', '┤'), ...rows.map(line), rule('└', '┴', '┘')];
}

/** Draw a rounded border "width" columns wide around lines; lines too long for it are cut. "paint" colours the border only. */
export function box(lines: string[], width: number, paint: (s: string) => string): string[] {
  const inner = Math.max(1, width - 4);
  const side = paint('│');
  return [
    paint('╭' + '─'.repeat(inner + 2) + '╮'),
    ...lines.map((line) => side + ' ' + padEnd(truncate(line, inner), inner) + ' ' + side),
    paint('╰' + '─'.repeat(inner + 2) + '╯'),
  ];
}

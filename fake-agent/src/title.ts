// The terminal title, in the way of each of the three tools: what they work on, and a mark that moves
// while they do. (What the real ones set is described in server/src/sessions/title.ts.)

import { basename } from 'node:path';
import type { Flavor } from './engine.ts';

const TOPIC_MAX = 37;
const CLAUDE_FRAMES = ['⠂', '⠐'];
const CODEX_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export interface TitleState {
  /** The first prompt of the conversation; null before there is one. */
  topic: string | null;
  cwd: string;
  /** Counts up while a turn runs; null when none does. */
  frame: number | null;
}

export function terminalTitle(flavor: Flavor, { topic, cwd, frame }: TitleState): string {
  const line = topic?.replace(/\s+/g, ' ').trim() ?? '';
  const about = line.length > TOPIC_MAX ? line.slice(0, TOPIC_MAX) + '…' : line;
  const mark = (frames: string[]) => frames[(frame ?? 0) % frames.length];
  switch (flavor) {
    case 'claude':
      return (frame === null ? '✳' : mark(CLAUDE_FRAMES)) + ' ' + (about || 'Claude Code');
    case 'codex':
      return (frame === null ? '' : mark(CODEX_FRAMES) + ' ') + basename(cwd);
    case 'opencode':
      return about ? 'OC | ' + about : 'OpenCode';
  }
}

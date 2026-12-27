// The key bar's tmux group: what each key sends to a terminal that is a tmux client.
// tmux takes a command as its prefix key followed by one more key; these keys send both at
// once, so "detach" is one tap instead of Ctrl, b, d. Pure (tmuxKeys.test.ts).
import { ctrlChar } from './keys.ts';

export type TmuxKeyId = 'prefix' | 'detach' | 'next-window' | 'previous-window' | 'new-window' | 'copy-mode' | 'leave-copy-mode';

/** The key that follows the prefix, from tmux's default key table. */
const FOLLOW_UP: Record<Exclude<TmuxKeyId, 'prefix' | 'leave-copy-mode'>, string> = {
  detach: 'd',
  'next-window': 'n',
  'previous-window': 'p',
  'new-window': 'c',
  'copy-mode': '[',
};

/** tmux's prefix unless the person changed it. */
const DEFAULT_PREFIX = 'C-b';

/**
 * The bytes of a prefix key as tmux names it (`tmux show-options -gv prefix`): "C-b" → ^B,
 * "C-Space" → NUL, "M-a" → ESC a, "`" → itself. Null for a key this bar cannot send (F12, "None").
 */
export function prefixBytes(prefix: string | null): string | null {
  const name = prefix ?? DEFAULT_PREFIX;
  if (name.length === 1) return name;
  const ctrl = /^C-(.+)$/.exec(name);
  if (ctrl) return ctrlChar(ctrl[1] === 'Space' ? ' ' : (ctrl[1] ?? ''));
  const meta = /^M-(.)$/.exec(name);
  if (meta) return '\x1b' + meta[1];
  return null;
}

/** What leaves copy mode ("scroll") in both of tmux's copy-mode key tables, vi and emacs: no prefix, it is a key of the mode itself. */
const LEAVE_COPY_MODE = 'q';

/** What a tmux key sends, or null when the prefix cannot be sent from here. */
export function tmuxSequence(key: TmuxKeyId, prefix: string | null): string | null {
  if (key === 'leave-copy-mode') return LEAVE_COPY_MODE;
  const bytes = prefixBytes(prefix);
  if (bytes === null) return null;
  return key === 'prefix' ? bytes : bytes + FOLLOW_UP[key];
}

/** "C-b" → "^B", for the prefix key's face; other prefixes as tmux writes them. */
export function prefixLabel(prefix: string | null): string {
  const ctrl = /^C-([a-z])$/i.exec(prefix ?? DEFAULT_PREFIX);
  return ctrl ? '^' + (ctrl[1] ?? '').toUpperCase() : (prefix ?? DEFAULT_PREFIX);
}

// A list to choose from with arrows, Enter, number keys or a letter; Esc or Ctrl-C backs out.

import type { Key } from './term.ts';

export interface Choice<T> {
  label: string;
  value: T;
  /** A letter that picks this choice directly. */
  hotkey?: string;
}

export class SelectList<T> {
  readonly choices: Choice<T>[];
  index = 0;

  constructor(choices: Choice<T>[]) {
    this.choices = choices;
  }

  /**
   * Returns the chosen value, null when the user backed out, or undefined while
   * the choice is still open.
   */
  handle(key: Key): T | null | undefined {
    const count = this.choices.length;
    switch (key.name) {
      case 'up':
      case 'left':
      case 'shift-tab':
        this.index = (this.index + count - 1) % count;
        return undefined;
      case 'down':
      case 'right':
      case 'tab':
        this.index = (this.index + 1) % count;
        return undefined;
      case 'enter':
        return this.choices[this.index]?.value ?? null;
      case 'esc':
      case 'ctrl-c':
        return null;
      case 'text': {
        const typed = key.text.toLowerCase();
        const byNumber = /^[1-9]$/.test(typed) ? this.choices[Number(typed) - 1] : undefined;
        const chosen = byNumber ?? this.choices.find((choice) => choice.hotkey === typed);
        return chosen ? chosen.value : undefined;
      }
      default:
        return undefined;
    }
  }

  /** The choices that fit in "rows" lines around the selected one, with their positions. */
  window(rows: number): { choice: Choice<T>; position: number; selected: boolean }[] {
    const size = Math.max(1, rows);
    const start = Math.max(0, Math.min(this.index - Math.floor(size / 2), this.choices.length - size));
    return this.choices
      .slice(start, start + size)
      .map((choice, i) => ({ choice, position: start + i, selected: start + i === this.index }));
  }
}

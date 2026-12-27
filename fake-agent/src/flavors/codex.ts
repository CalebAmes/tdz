// The look of the Codex CLI: header box, "›" prompt, "•" bullets, approval prompt.

import { VERSION } from '../args.ts';
import type { Conversation } from '../conversation.ts';
import { formatTokens } from '../conversation.ts';
import type { Decision, ToolCall, Usage } from '../engine.ts';
import type { InlineSkin, InputState } from '../inline.ts';
import { box } from '../render.ts';
import type { Choice, SelectList } from '../select.ts';
import { padEnd, shortPath, style, truncate, wrapText } from '../term.ts';

const CYAN = 80;
const GREEN = 114;
const RED = 203;
const MAGENTA = 176;
const SHADE = 236;

const PLACEHOLDERS = ['Ask Codex to do anything', 'Explain this codebase', 'Find and fix a bug in @filename', 'Write tests for @filename'];
const MENU_ROWS = 8;

function diffLine(line: string): string {
  return line.startsWith('+') ? style.fg(GREEN, line) : line.startsWith('-') ? style.fg(RED, line) : line;
}

/** "  └ first" then the rest lined up under it. */
function hanging(lines: string[], width: number): string[] {
  return lines.map((line, i) => style.dim(i === 0 ? '  └ ' : '    ') + truncate(line, width - 4));
}

function statusLines(conversation: Conversation, width: number): string[] {
  const { totals, session } = conversation;
  return box(
    [
      `>_ ${style.bold('OpenAI Codex (fake)')} ${style.dim(`(v${VERSION})`)}`,
      '',
      style.dim('model:     ') + conversation.model,
      style.dim('directory: ') + shortPath(conversation.cwd, width - 15),
      style.dim('session:   ') + session.id,
      style.dim('tokens:    ') + `${formatTokens(totals.inputTokens)} in · ${formatTokens(totals.outputTokens)} out`,
    ],
    width,
    style.dim,
  );
}

export const codexSkin: InlineSkin = {
  theme: { code: (line) => style.fg(CYAN, line), accent: (text) => style.dim(text) },
  bullet: '• ',
  modes: [''],

  commands: {
    help: { about: 'show this help', run: (app) => app.showHelp() },
    new: {
      about: 'start a new session',
      run: (app) => {
        app.startOver(false);
        app.say('Started a new session.');
      },
    },
    status: {
      about: 'show model, directory, session id and token use',
      run: (app) => app.print((width) => [...statusLines(app.conversation, Math.min(width, 62)), '']),
    },
    quit: { about: 'leave', run: (app) => app.quit(0) },
    exit: { about: 'leave', run: (app) => app.quit(0) },
  },

  welcome(conversation: Conversation, width: number): string[] {
    const boxWidth = Math.min(width, 56);
    return [
      ...box(
        [
          `>_ ${style.bold('OpenAI Codex (fake)')} ${style.dim(`(v${VERSION})`)}`,
          '',
          style.dim('model:     ') + conversation.model,
          style.dim('directory: ') + shortPath(conversation.cwd, boxWidth - 15),
        ],
        boxWidth,
        style.dim,
      ),
      '',
      style.dim('  To get started, describe a task or try:'),
      '  /help' + style.dim(' - commands and test hooks'),
      '  /status' + style.dim(' - session and token use'),
    ];
  },

  echo(prompt: string, width: number): string[] {
    return wrapText(prompt, width - 3).map((line, i) =>
      style.bg(SHADE, padEnd(style.bold(i === 0 ? '› ' : '  ') + line, width - 1)),
    );
  },

  note(text: string, width: number): string[] {
    return wrapText(text, width - 2).map((line, i) => style.dim((i === 0 ? '• ' : '  ') + line));
  },

  input(state: InputState, conversation: Conversation, width: number) {
    const placeholder = PLACEHOLDERS[conversation.session.turns.length % PLACEHOLDERS.length] ?? '';
    const typed = state.isEmpty
      ? [style.bold('› ') + style.dim(placeholder)]
      : state.layout.lines.map((line, i) => style.bold(i === 0 ? '› ' : '  ') + line);
    const used = conversation.totals.inputTokens + conversation.totals.outputTokens;
    const keys = width < 50 ? '⏎ send · ⌃C quit' : '⏎ send · ⌃J newline · ⌃C quit';
    const hint = state.notice ?? `${keys} · ${formatTokens(used)} tokens`;
    return {
      lines: [...typed, '', '  ' + style.dim(hint)],
      cursor: { row: state.layout.row, col: 2 + state.layout.col },
    };
  },

  status(frame: number, seconds: number): string {
    const glyph = Math.floor(frame / 4) % 2 === 0 ? '•' : '◦';
    return `${glyph} ${style.bold('Working')}${style.dim(` (${seconds}s • esc to interrupt)`)}`;
  },

  toolHead(call: ToolCall, width: number): string[] {
    const bullet = style.fg(call.tool === 'read' ? CYAN : GREEN, '•') + ' ';
    switch (call.tool) {
      case 'read':
        return [bullet + style.bold('Explored')];
      case 'bash':
        return [bullet + style.bold('Ran') + ' ' + style.fg(CYAN, truncate(call.target, width - 6))];
      case 'edit':
        return [bullet + style.bold('Edited') + ' ' + truncate(call.target, width - 17) + ' ' + style.dim('(+2 -1)')];
      case 'write':
        return [bullet + style.bold('Added to') + ' ' + truncate(call.target, width - 11)];
    }
  },

  toolResult(call: ToolCall, width: number): string[] {
    if (call.tool === 'read') return hanging([`${style.fg(CYAN, 'Read')} ${call.target}`], width);
    if (call.tool === 'write') return hanging([call.summary], width);
    return hanging(call.output.map(diffLine), width);
  },

  permission(call: ToolCall, width: number): { heading: string[]; choices: Choice<Decision>[] } {
    const inner = width - 6;
    const detail = call.tool === 'bash'
      ? wrapText('$ ' + call.target, inner).map((line) => '    ' + line)
      : ['    ' + shortPath(call.target, inner), ...call.output.map((line) => '    ' + diffLine(truncate(line, inner)))];
    const question = call.tool === 'bash' ? 'Would you like to run the following command?' : 'Would you like to make the following edits?';
    return {
      heading: [...wrapText(question, width - 2).map((line) => '  ' + style.bold(line)), '', ...detail, ''],
      choices: [
        { label: 'Yes, proceed', value: 'yes', hotkey: 'y' },
        { label: "Yes, and don't ask again this session", value: 'always', hotkey: 'a' },
        { label: 'No, and tell Codex what to do differently', value: 'no', hotkey: 'n' },
      ],
    };
  },

  menu(heading: string[], list: SelectList<unknown>, width: number): string[] {
    const rows = list.window(MENU_ROWS).flatMap(({ choice, position, selected }) => {
      const label = `${position + 1}. ${choice.label}` + (choice.hotkey ? ` (${choice.hotkey})` : '');
      return wrapText(label, width - 6).map((line, i) => {
        const text = (i === 0 ? (selected ? '› ' : '  ') : '     ') + line;
        return selected ? style.fg(MAGENTA, style.bold(text)) : text;
      });
    });
    return [...heading, ...rows, '', style.dim('  Press enter to confirm or esc to cancel')];
  },

  interrupted(width: number): string[] {
    const lines = wrapText('Conversation interrupted - tell the model what to do differently.', width - 2);
    return lines.map((line, i) => style.fg(RED, (i === 0 ? '■ ' : '  ') + line));
  },

  finished(usage: Usage, width: number): string[] {
    const label = `─ Worked for ${usage.seconds}s `;
    return [style.dim(label + '─'.repeat(Math.max(0, width - label.length - 1))), ''];
  },

  goodbye(conversation: Conversation): string[] {
    const { totals, session } = conversation;
    const total = totals.inputTokens + totals.outputTokens;
    return [
      style.dim(`Token usage: total=${total} input=${totals.inputTokens} output=${totals.outputTokens}`),
      style.dim('To continue this session, run ') + `codex resume ${session.id}`,
    ];
  },
};

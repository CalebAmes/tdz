// The look of Claude Code: welcome box, rounded input box, "⏺" answers and tool
// calls, a numbered permission dialog.

import { VERSION } from '../args.ts';
import type { Conversation } from '../conversation.ts';
import { formatCost, formatTokens } from '../conversation.ts';
import type { Decision, ToolCall } from '../engine.ts';
import type { InlineSkin, InputState } from '../inline.ts';
import { resetText } from '../limit.ts';
import { box } from '../render.ts';
import type { Choice, SelectList } from '../select.ts';
import { shortPath, stringWidth, style, truncate, wrapText } from '../term.ts';

const ORANGE = 209;
const GREEN = 114;
const RED = 203;
const BLUE = 111;
const GRAY = 244;

const SPINNER = ['·', '✢', '✳', '✶', '✻', '✽'];
const VERBS = ['Pondering', 'Jacking in', 'Decrypting', 'Noodling', 'Rerouting', 'Ruminating', 'Overclocking', 'Simmering'];
const MENU_ROWS = 8;

const TOOL_NAMES: Record<ToolCall['tool'], string> = { read: 'Read', edit: 'Update', bash: 'Bash', write: 'Write' };

const orange = (s: string) => style.fg(ORANGE, s);

function diffLine(line: string): string {
  return line.startsWith('+') ? style.fg(GREEN, line) : line.startsWith('-') ? style.fg(RED, line) : line;
}

/** "  ⎿  first" then the rest lined up under it. */
function hanging(lines: string[], width: number): string[] {
  return lines.map((line, i) => style.dim(i === 0 ? '  ⎿  ' : '     ') + truncate(line, width - 5));
}

export const claudeSkin: InlineSkin = {
  theme: { code: (line) => style.fg(BLUE, line), accent: (text) => style.dim(text) },
  bullet: '⏺ ',
  modes: ['? for shortcuts', '⏵⏵ accept edits on (shift+tab to cycle)', '⏸ plan mode on (shift+tab to cycle)'],

  commands: {
    help: { about: 'show this help', run: (app) => app.showHelp() },
    clear: { about: 'clear the screen and start a new conversation', run: (app) => app.startOver(true) },
    compact: {
      about: 'pretend to summarise the conversation',
      run: async (app) => {
        await app.pretendToWork(1500);
        app.say('Compacted. The earlier conversation is now a summary (not really).');
      },
    },
    model: { about: 'choose the model', run: (app) => app.chooseModel() },
    exit: { about: 'leave', run: (app) => app.quit(0) },
    quit: { about: 'leave', run: (app) => app.quit(0) },
  },

  welcome(conversation: Conversation, width: number): string[] {
    const boxWidth = Math.min(width, 58);
    return box(
      [
        orange('✻') + ' Welcome to ' + style.bold('Claude Code') + ' (fake)!',
        '',
        style.dim(`  v${VERSION} · /help for help`),
        style.dim('  model: ' + conversation.model),
        style.dim('  cwd: ' + shortPath(conversation.cwd, boxWidth - 11)),
        ...conversation.addDirs.map((dir) => style.dim('  also: ' + shortPath(dir, boxWidth - 12))),
      ],
      boxWidth,
      orange,
    );
  },

  echo(prompt: string, width: number): string[] {
    return wrapText(prompt, width - 2).map((line, i) => style.dim((i === 0 ? '> ' : '  ') + line));
  },

  note(text: string, width: number): string[] {
    return hanging(wrapText(text, width - 5), width);
  },

  input(state: InputState, conversation: Conversation, width: number) {
    const typed = state.layout.lines.map((line, i) => (i === 0 ? '> ' : '  ') + line);
    const mode = this.modes[state.mode] ?? '';
    const tasks = conversation.background.length;
    // (as the real one: what does not fit is cut off at the end, "esc to interrupt" before anything else)
    const facts = [tasks > 0 && `${tasks} background task${tasks === 1 ? '' : 's'}`, state.working ? 'esc to interrupt' : tasks > 0 && '↓ to manage'].filter((fact) => fact !== false);
    const left = state.notice ?? (facts.length === 0 ? mode : [mode.replace(/ \(.*/, ''), ...facts].join(' · '));
    const right = `${formatTokens(conversation.totals.outputTokens)} tokens`;
    const gap = width - 4 - stringWidth(left) - stringWidth(right);
    const hint = gap >= 2 ? left + ' '.repeat(gap) + right : left;
    const reset = state.waitingFor;
    const waiting = reset === null ? [] : [`Usage limit reached · limit resets ${resetText(reset)}`, `Continuing automatically at ${resetText(reset)} · esc to cancel`];
    return {
      lines: [...box(typed, width, (s) => style.fg(GRAY, s)), '  ' + style.dim(truncate(hint, width - 2)), ...waiting.map((line) => '  ' + truncate(line, width - 2))],
      cursor: { row: 1 + state.layout.row, col: 4 + state.layout.col },
    };
  },

  status(frame: number, seconds: number, turn: number): string {
    const glyph = SPINNER[frame % SPINNER.length] ?? '';
    const verb = VERBS[turn % VERBS.length] ?? '';
    return orange(`${glyph} ${verb}…`) + style.dim(` (${seconds}s · ↓ ${formatTokens(seconds * 40)} tokens)`);
  },

  toolHead(call: ToolCall, width: number): string[] {
    const name = TOOL_NAMES[call.tool];
    return [style.fg(GREEN, '⏺') + ' ' + style.bold(name) + truncate(`(${call.target})`, width - 2 - name.length)];
  },

  toolResult(call: ToolCall, width: number): string[] {
    if (call.tool === 'bash') return hanging(call.output, width);
    return [...hanging([call.summary], width), ...call.output.map((line) => '     ' + diffLine(truncate(line, width - 5)))];
  },

  permission(call: ToolCall, width: number): { heading: string[]; choices: Choice<Decision>[] } {
    const inner = width - 6;
    const detail = call.tool === 'bash'
      ? wrapText(call.target, inner).map((line) => '  ' + line)
      : ['  ' + shortPath(call.target, inner), ...call.output.map((line) => '  ' + diffLine(truncate(line, inner)))];
    return {
      heading: [style.bold(call.tool === 'bash' ? 'Bash command' : 'Edit file'), '', ...detail, '', 'Do you want to proceed?'],
      choices: [
        { label: 'Yes', value: 'yes' },
        { label: "Yes, and don't ask again this session", value: 'always' },
        { label: 'No, and tell Claude what to do differently (esc)', value: 'no' },
      ],
    };
  },

  menu(heading: string[], list: SelectList<unknown>, width: number): string[] {
    const inner = width - 4;
    const rows = list.window(MENU_ROWS).flatMap(({ choice, position, selected }) => {
      const label = `${position + 1}. ${choice.label}`;
      const indent = ' '.repeat(label.indexOf(' ') + 1);
      return wrapText(label, inner - 2 - indent.length).map((line, i) => {
        const text = (i === 0 ? (selected ? '❯ ' : '  ') : '  ' + indent) + line;
        return selected ? style.fg(BLUE, text) : text;
      });
    });
    return box([...heading, ...rows], width, (s) => style.fg(BLUE, s));
  },

  interrupted(width: number): string[] {
    return hanging(wrapText('Interrupted · What should Claude do instead?', width - 5), width).map((line) => style.fg(RED, line));
  },

  finished(): string[] {
    return [];
  },

  goodbye(conversation: Conversation): string[] {
    const { totals, session } = conversation;
    return [
      style.dim(`Total cost: ${formatCost(totals)} (fake) · ${formatTokens(totals.inputTokens + totals.outputTokens)} tokens`),
      style.dim(`Resume this session with: claude --resume ${session.id}`),
    ];
  },
};

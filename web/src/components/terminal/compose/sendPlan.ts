// What the compose bar sends for a message: pure, unit-tested (sendPlan.test.ts).
//
// A SHORT ANSWER ("n", "y", "3", "no": one line, at most 3 characters, no spaces) is TYPED:
// the bytes a keyboard would send. That is how the agents' dialogs take an answer; a pasted
// "n" is ignored by them.
// Everything else is PASTED, exactly as a terminal would paste it: line breaks become CR, and
// when the program switched on bracketed paste (all three agents do) the text is wrapped in
// ESC[200~ … ESC[201~ so it arrives as ONE prompt. Typing it instead would be dangerous: with
// a question on screen its letters are hotkeys ("another question" starts with "a" = "yes,
// don't ask again").
// Then, after a short pause, Enter (CR) submits it. The pause matters: some programs (codex
// among them) treat an Enter that arrives in the same burst as fast input as part of it. The
// Enter after a paste is "guarded": the sender checks the screen first (shared/asking.ts),
// because a dialog would take that Enter as "confirm the highlighted choice".

export type SendStep = {
  /** Wait this long after the previous step before sending. */
  delayMs: number;
  data: string;
  /** Hold this step back if the agent is asking something by then (see shared/asking.ts). */
  guard?: boolean;
};

export type SendOptions = {
  /** The program asked for bracketed paste (xterm tracks it: term.modes.bracketedPasteMode). Only multi-line messages are pasted. */
  bracketedPaste: boolean;
  /** Press Enter after the text. Off for "insert only": the text lands in the agent's input box. */
  submit: boolean;
};

export const SUBMIT_DELAY_MS = 120;
export const SHORT_ANSWER_MAX = 3;

/** One line, at most SHORT_ANSWER_MAX characters, no spaces: an answer to a question, typed as keys. */
export function isShortAnswer(message: string): boolean {
  return message !== '' && message.length <= SHORT_ANSWER_MAX && !/\s/.test(message);
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/**
 * The text as it should be pasted: \r\n and \r line ends become \n, trailing blank lines go, and
 * control characters other than tab and line break are dropped. A message is prose: an ESC in
 * it (from a copied snippet) would end a bracketed paste early and turn the rest into keys.
 */
export function cleanMessage(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    .replace(/\s+$/, '');
}

/** The text as a terminal sends a paste: line breaks as CR, in brackets when the program asked for them. */
function pasted(message: string, bracketedPaste: boolean): string {
  const text = message.replace(/\n/g, '\r');
  return bracketedPaste ? PASTE_START + text + PASTE_END : text;
}

/**
 * What the key bar's Paste key sends: the text, never an Enter. null: it must not be sent, because it
 * has several lines and the program did not ask for bracketed paste, so each line break would be an
 * Enter and every line but the last would run.
 */
export function planPaste(text: string, bracketedPaste: boolean): SendStep[] | null {
  const message = cleanMessage(text);
  if (message === '') return [];
  if (!bracketedPaste && message.includes('\n')) return null;
  return [{ delayMs: 0, data: pasted(message, bracketedPaste) }];
}

export function planSend(text: string, options: SendOptions): SendStep[] {
  const message = cleanMessage(text);
  const steps: SendStep[] = [];
  const short = isShortAnswer(message);
  if (short) {
    steps.push({ delayMs: 0, data: message }); // typed
  } else if (message !== '') {
    steps.push({ delayMs: 0, data: pasted(message, options.bracketedPaste) });
  }
  if (!options.submit) return steps;
  if (message === '') steps.push({ delayMs: 0, data: '\r' }); // SEND on an empty box: just Enter, like the ⏎ key
  else steps.push({ delayMs: SUBMIT_DELAY_MS, data: '\r', ...(short ? {} : { guard: true }) });
  return steps;
}

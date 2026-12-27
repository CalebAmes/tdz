// Programs ask the terminal questions (where is the cursor? what are you? what colour is the
// background?) and a terminal answers by "typing" the reply. In TDZ the session host's own
// emulator is the one that answers, always, whether or not a browser is attached. If browser
// terminals answered too, a program would get one extra reply per viewer, as garbage in its
// input. So every query is swallowed here before xterm can answer it.
import type { Terminal } from '@xterm/xterm';

const swallow = () => true;

export function silenceQueryReplies(term: Terminal): void {
  const p = term.parser;
  p.registerCsiHandler({ final: 'c' }, swallow); // primary device attributes
  p.registerCsiHandler({ prefix: '>', final: 'c' }, swallow); // secondary device attributes
  p.registerCsiHandler({ prefix: '=', final: 'c' }, swallow); // tertiary device attributes
  p.registerCsiHandler({ final: 'n' }, swallow); // device status / cursor position report
  p.registerCsiHandler({ prefix: '?', final: 'n' }, swallow); // DEC-specific status reports
  p.registerCsiHandler({ intermediates: '$', final: 'p' }, swallow); // request ANSI mode
  p.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, swallow); // request DEC private mode
  p.registerCsiHandler({ prefix: '>', final: 'q' }, swallow); // terminal name and version
  p.registerCsiHandler({ prefix: '?', final: 'u' }, swallow); // keyboard protocol flags
  p.registerDcsHandler({ intermediates: '$', final: 'q' }, swallow); // request status string
  p.registerDcsHandler({ intermediates: '+', final: 'q' }, swallow); // request termcap entries
  // Colour commands set a colour or, with "?", ask for it. Only the questions are swallowed.
  for (const osc of [4, 10, 11, 12]) p.registerOscHandler(osc, (data) => data.includes('?'));
}

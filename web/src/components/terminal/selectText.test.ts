import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinRows, sameSpot, spotAt, tidyText } from './selectText.ts';
import type { Span } from './selectText.ts';

const row = (text: string, wrapped = false) => ({ text, wrapped });
const cut = (text: string, span: Span | null) => span && text.slice(span.from, span.to);
/** What a press on the first `on` in the text selects. */
const pressed = (text: string, on: string, shift = 0) => cut(text, spotAt(text, text.indexOf(on) + shift));

test('rows the terminal wrapped are one line; blanks at line ends and blank lines at the end go', () => {
  const rows = [row('$ echo a long   '), row(' line', true), row('two  '), row(''), row('three'), row('   '), row('')];
  assert.equal(joinRows(rows).text, '$ echo a long    line\ntwo\n\nthree');
  assert.equal(tidyText('a  \n\nb\t\n\n \n'), 'a\n\nb');
});

test('a place in a row is found again in the text, also on a wrapped row, past a line end and below the text', () => {
  const rows = [row('one  '), row('two and '), row('more', true), row('three'), row('')];
  const at = (y: number, offset: number) => {
    const { text, offset: place } = joinRows(rows, { row: y, offset });
    return text.slice(0, place!) + '|' + text.slice(place!);
  };
  assert.equal(at(0, 1), 'o|ne\ntwo and more\nthree');
  assert.equal(at(2, 2), 'one\ntwo and mo|re\nthree');
  assert.equal(at(0, 40), 'one|\ntwo and more\nthree');
  assert.equal(at(4, 3), 'one\ntwo and more\nthree|');
  assert.equal(joinRows(rows).offset, null);
});

test('a press selects the word: a path, an address, without quotes, brackets around it and punctuation after it', () => {
  const text = 'see "src/a b.ts", (https://x.io/a?b=c). run foo(1) now: ok';
  assert.equal(pressed(text, 'src'), 'src/a');
  assert.equal(pressed(text, 'b.ts'), 'b.ts');
  assert.equal(pressed(text, 'x.io'), 'https://x.io/a?b=c');
  assert.equal(pressed(text, 'foo'), 'foo(1)');
  assert.equal(pressed(text, 'now'), 'now');
  assert.equal(pressed('│you│', 'you'), 'you');
  assert.equal(pressed('wait ... go', '...'), '...', 'nothing but punctuation stays as it is');
});

test('beside a word a press selects the line, or what is between two frame lines; on an empty line nothing', () => {
  assert.equal(pressed('a\n  two words\nb', '  two'), 'two words');
  assert.equal(pressed('a\n  two words\nb', 'words', 5), 'two words');
  assert.equal(pressed('│ > ask me │', ' me'), '> ask me');
  assert.equal(pressed('left side │ right  side', '  side'), 'right  side');
  const text = 'above\n\n─────\n\nbelow';
  for (const place of [6, 9, 13]) assert.deepEqual(spotAt(text, place), { from: 5, to: 5 });
  assert.deepEqual(spotAt('', 0), { from: 0, to: 0 });
});

test('the same place in the fuller text: among equal lines the one with the same neighbours', () => {
  const other = Array.from({ length: 300 }, (_, i) => 'ok\nstep ' + i).join('\n') + '\n$';
  const screen = 'ok\nstep 120\nok\nstep 121\nok\nstep 122\n [main]   12:00';
  const spot = spotAt(screen, screen.indexOf('ok', 5));
  const found = sameSpot(screen, spot, other)!;
  assert.equal(cut(other, found), 'ok');
  assert.ok(other.slice(found.from).startsWith('ok\nstep 121\n'));
});

test('a line cut in two on the screen, a line with tabs, a press beside the words', () => {
  const other = 'first\na long line that\twent over the edge of it\nlast';
  const screen = 'first\na long line that     went ov\ner the edge of it\nlast';
  assert.equal(cut(other, sameSpot(screen, spotAt(screen, screen.indexOf('went')), other)), 'went');
  assert.equal(cut(other, sameSpot(screen, spotAt(screen, screen.indexOf('edge')), other)), 'edge');
  assert.equal(cut(other, sameSpot(screen, spotAt(screen, screen.indexOf('  went')), other)), 'a long line that\twent ov');
});

test('one of two panes side by side; a pane that is not the one in the text; an empty line; an empty screen', () => {
  const other = 'alpha one\nbeta (two)\ngamma';
  const screen = 'alpha one  │zzz\nbeta (two) │yyy\ngamma      │';
  assert.equal(cut(other, sameSpot(screen, spotAt(screen, screen.indexOf('two')), other)), 'two');
  assert.equal(sameSpot(screen, spotAt(screen, screen.indexOf('yyy')), other), null);
  const gap = 'alpha one\n\ngamma';
  assert.deepEqual(sameSpot(gap, spotAt(gap, 10), 'x\nalpha one\n\ngamma'), { from: 11, to: 11 });
  assert.equal(sameSpot('', { from: 0, to: 0 }, 'x'), null);
});

// The generated sprite manifest must match the drawings it was made from: a source edited
// without running "npm run sprites" would show the wrong frames (or empty ones) in the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { akari } from '../sprites/akari.ts';
import { kasa } from '../sprites/kasa.ts';
import { maimai } from '../sprites/maimai.ts';
import { neji } from '../sprites/neji.ts';
import { zoneko } from '../sprites/zoneko.ts';
import { sprites } from './sprites.gen.ts';

type MadeAnimation = { row: number; frames: number; fps: number; loop: boolean };
type MadeSheet = { size: number; cols: number; rows: number; animations: Record<string, MadeAnimation> };
const MADE: Record<string, MadeSheet> = sprites;

const SOURCES = [zoneko, kasa, neji, akari, maimai];
const STATES = ['idle', 'working', 'waiting', 'dead', 'starting', 'done'];
/** The sheets as the app gets them: inlined in the generated stylesheet, one rule per character. */
const SHEETS_CSS = readFileSync(new URL('./sprites.gen.css', import.meta.url), 'utf8');

/** Width and height of the PNG inlined for this character, or null when there is no such rule. */
function inlinedSheetSize(name: string): { width: number; height: number } | null {
  const rule = new RegExp('\\.sprite-sheet--' + name + ' \\{\\s*background-image: url\\(data:image/png;base64,([A-Za-z0-9+/=]+)\\);').exec(SHEETS_CSS);
  if (!rule?.[1]) return null;
  const png = Buffer.from(rule[1], 'base64');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }; // the IHDR chunk
}

test('every character has a sheet in the manifest, and no sheet is left over', () => {
  assert.deepEqual(Object.keys(sprites).sort(), SOURCES.map((s) => s.name).sort());
});

for (const src of SOURCES) {
  test(src.name + ': the six animations, as generated', () => {
    const sheet = MADE[src.name];
    assert.ok(sheet);
    assert.equal(sheet.size, src.size);
    assert.deepEqual(Object.keys(src.animations), Object.keys(sheet.animations));
    assert.equal(sheet.rows, Object.keys(src.animations).length);
    for (const state of STATES) {
      const drawn = src.animations[state];
      const made: MadeAnimation | undefined = sheet.animations[state];
      assert.ok(drawn && made, state + ' is missing');
      assert.deepEqual({ frames: made.frames, fps: made.fps, loop: made.loop }, { frames: drawn.frames.length, fps: drawn.fps, loop: !drawn.once }, state);
    }
  });

  test(src.name + ': its sheet is in the stylesheet, the size the manifest says', () => {
    const sheet = MADE[src.name];
    assert.ok(sheet);
    assert.deepEqual(inlinedSheetSize(src.name), { width: sheet.cols * sheet.size, height: sheet.rows * sheet.size });
  });

  test(src.name + ': only the arrival plays once', () => {
    for (const state of STATES) assert.equal(Boolean(src.animations[state]?.once), state === 'starting', state);
  });
}

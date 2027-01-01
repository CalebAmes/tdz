// The color blocks of the app's themes (styles/themes.css; the original's are in tokens.css), read as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEMES } from '../../../shared/themes.ts';

const read = (name: string) => readFileSync(new URL('../styles/' + name, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** The tokens of the rule that begins with these selectors. */
function block(css: string, head: string): Map<string, string> {
  const from = css.indexOf(head);
  assert.ok(from >= 0, 'there is no ' + head);
  return new Map([...css.slice(from, css.indexOf('\n}', from)).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]));
}
const original = block(read('tokens.css'), ':root,\n.tswatch--original {');
const colorsOf = (id: string) => (id === 'original' ? original : block(read('themes.css'), `:root[data-theme='${id}'],\n.tswatch--${id} {`));

function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

test('the ground the server and the icons use is the one in the stylesheet', () => {
  for (const { id, ground } of THEMES) assert.equal(colorsOf(id).get('--bg-0'), ground, id);
});

test("a theme sets every color: none of the original's shows through", () => {
  const shared = (value: string) => value.startsWith('var(') || value.startsWith('rgb(var('); // made of other tokens
  for (const { id, city } of THEMES) {
    const own = colorsOf(id);
    const unused = (name: string) => !city && name.startsWith('--city-');
    assert.deepEqual([...original].filter(([name, value]) => !shared(value) && !unused(name) && !own.has(name)).map(([name]) => name), [], id);
    for (const [name, value] of own) {
      const twin = own.get(name + '-rgb');
      if (twin && value.startsWith('#')) assert.equal(twin, [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)).join(' '), id + ' ' + name);
    }
  }
});

test('text is at least 4.5:1 on every ground it stands on, in the quiet themes', () => {
  for (const { id } of THEMES.filter((theme) => theme.quiet)) {
    const own = colorsOf(id);
    const words = ['--text', '--text-dim', '--text-faint', '--text-bright', '--text-warm', '--red', '--pink', '--rose', '--amber', '--steel', '--jade', '--danger', '--state-quiet', ...[...own.keys()].filter((name) => /^--(agent-[a-z]+|ansi-bright-[a-z]+|term-fg)$/.test(name) && !name.endsWith('-rgb'))];
    for (const name of words) for (const ground of ['--bg-0', '--bg-1', '--bg-2']) assert.ok(contrast(own.get(name)!, own.get(ground)!) >= 4.5, `${id}: ${name} on ${ground}`);
  }
});

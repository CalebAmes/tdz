// The color blocks of the app's themes (styles/themes.css; the original's are in tokens.css) and of zen mode's
// (styles/zen-themes.css), read as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEMES, themeOf } from '../../../shared/themes.ts';
import { ZEN_THEMES } from './zen.ts';

const read = (name: string) => readFileSync(new URL('../styles/' + name, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** The tokens of the rule that begins with these selectors. */
function block(css: string, head: string): Map<string, string> {
  const from = css.indexOf(head);
  assert.ok(from >= 0, 'there is no ' + head);
  return new Map([...css.slice(from, css.indexOf('\n}', from)).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]));
}
const original = block(read('tokens.css'), ':root,\n.tswatch {');
/** In the order main.tsx loads them; four themes start from the colors of zen mode's. */
const rules = [...(read('zen-themes.css') + read('themes.css')).matchAll(/([^{}]+)\{[^{}]*\n\}/g)].map((m) => ({ text: m[0], heads: m[1]!.split(',').map((head) => head.trim()) }));
function colorsOf(id: string): Map<string, string> {
  if (id === 'original') return original;
  const own = rules.filter(({ heads }) => heads.includes(`:root[data-theme='${id}']`));
  assert.ok(own.length > 0 && own.every(({ heads }) => heads.includes('.tswatch--' + id)), id + ': the page and the preview take the same');
  return new Map(own.flatMap(({ text }) => [...block(text, '{')]));
}
const zenColorsOf = (id: string) => block(read('zen-themes.css'), `:root[data-zen='${id}'],\n.zswatch--${id} {`);

function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** How far apart two colors look (OKLab). */
function distance(a: string, b: string): number {
  const [p, q] = [a, b].map((hex) => {
    const [r, g, l] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    const [x, y, z] = [0.4122 * r + 0.5363 * g + 0.0514 * l, 0.2119 * r + 0.6807 * g + 0.1074 * l, 0.0883 * r + 0.2817 * g + 0.63 * l].map(Math.cbrt) as [number, number, number];
    return [0.2105 * x + 0.7936 * y - 0.0041 * z, 1.978 * x - 2.4286 * y + 0.4506 * z, 0.0259 * x + 0.7828 * y - 0.8087 * z];
  }) as [number[], number[]];
  return Math.hypot(...p.map((v, i) => v - q[i]!));
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

test('the ground and the dot the server and the icons use are the ones in the stylesheet', () => {
  for (const { id, ground } of THEMES) assert.equal(colorsOf(id).get('--bg-0'), ground, id);
  for (const { id, dot } of THEMES.filter((theme) => theme.quiet)) assert.equal(colorsOf(id).get('--amber'), dot, id);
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
    const words = ['--text', '--text-dim', '--text-faint', '--text-bright', '--text-warm', '--pink', '--rose', '--amber', '--steel', '--jade', '--danger', '--state-quiet', ...[...own.keys()].filter((name) => /^--agent-[a-z]+$/.test(name) && !name.endsWith('-rgb'))];
    for (const name of words) for (const ground of ['--bg-0', '--bg-1', '--bg-2']) assert.ok(contrast(own.get(name)!, own.get(ground)!) >= 4.5, `${id}: ${name} on ${ground}`);
    for (const [name, value] of own) if (/^--(ansi-(?!black)|term-fg)/.test(name)) assert.ok(contrast(value, own.get('--bg-0')!) >= 4.5, `${id}: ${name}`); // (only ever on the ground)
    // the accent is no text there: a fill with words on it, and marks on the page and in its boxes
    const onAccent = own.get('--on-accent') ?? own.get('--bg-0')!;
    for (const fill of ['--red', '--red-lit']) assert.ok(contrast(own.get(fill)!, onAccent) >= 4.5, `${id}: words on ${fill}`);
    for (const ground of ['--bg-0', '--bg-1']) assert.ok(contrast(own.get('--red')!, own.get(ground)!) >= 3, `${id}: a mark on ${ground}`);
    assert.ok(contrast(own.get('--tmux-bar-text')!, own.get('--tmux-bar')!) >= 4.5, id + ": tmux's line");
  }
});

test('in the quiet themes no state looks like the accent', () => {
  for (const { id } of THEMES.filter((theme) => theme.quiet)) {
    const own = colorsOf(id);
    for (const state of ['--jade', '--rose', '--amber', '--danger', '--state-quiet']) assert.ok(distance(own.get(state)!, own.get('--red')!) > 0.07, `${id}: ${state}`);
  }
});

test('the themes zen mode has too have its ground, text, accent and terminal', () => {
  for (const { id, name } of ZEN_THEMES) {
    assert.equal(themeOf(id).name, name);
    if (id === 'night-city') continue; // of its own accent: below
    const [app, zen] = [colorsOf(id), zenColorsOf(id)];
    for (const [token, value] of zen) if (/^--(bg|line|text|red|ansi|term|tmux)/.test(token)) assert.equal(app.get(token), value, id + ' ' + token);
  }
});

test("zen mode's night city has the ground, the text and the terminal of the app's, and its own accent", () => {
  const [app, zen] = [colorsOf('night-city'), zenColorsOf('night-city')];
  for (const [name, value] of app) if (/^--(bg|line|text|ansi|term)/.test(name)) assert.equal(zen.get(name), value, name);
  assert.notEqual(zen.get('--red'), app.get('--red'));
});

test('text is at least 4.5:1 on every ground it stands on, in zen mode', () => {
  for (const { id } of ZEN_THEMES) {
    const own = zenColorsOf(id);
    for (const [name, value] of own) {
      if (/^--ansi-(?!black)/.test(name) || name === '--term-fg') assert.ok(contrast(value, own.get('--bg-0')!) >= 4.5, `${id}: ${name}`); // (only ever on the ground)
      const twin = own.get(name + '-rgb');
      if (twin) assert.equal(twin, [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)).join(' '), id + ' ' + name);
      if (/^--(text|red|pink|rose|amber|steel|jade|danger|state-quiet|agent)/.test(name) && !name.endsWith('-rgb')) for (const ground of ['--bg-0', '--bg-1', '--bg-2']) assert.ok(contrast(value, own.get(ground)!) >= 4.5, `${id}: ${name} on ${ground}`);
    }
    assert.ok(contrast(own.get('--tmux-bar-text')!, own.get('--tmux-bar')!) >= 4.5, id + ": tmux's line");
  }
});

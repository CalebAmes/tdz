// The cast: which pixel character stands in for which kind of session, so a glance at a card
// tells the kind by its silhouette. The drawings are in web/sprites/ (one file each).
import type { AgentKind } from '../../../shared/api.ts';
import type { SpriteName } from './Sprite.tsx';

export type Character = {
  sprite: SpriteName;
  name: string;
  /** the name in Japanese, for labels */
  jp: string;
  kind: AgentKind;
  /** what to look for, in a few words (shown in the style guide) */
  tell: string;
};

export const CAST: readonly Character[] = [
  { sprite: 'kasa', name: 'Kasa', jp: '笠', kind: 'claude', tell: 'a wide paper hat, a scarf in the wind' },
  { sprite: 'neji', name: 'Neji', jp: 'ネジ', kind: 'codex', tell: 'a screen for a head, balancing on one wheel' },
  { sprite: 'akari', name: 'Akari', jp: '灯', kind: 'opencode', tell: 'a paper lantern with one eye, afloat' },
  { sprite: 'maimai', name: 'Maimai', jp: 'マイマイ', kind: 'shell', tell: 'a snail: it brings its own shell' },
  { sprite: 'zoneko', name: 'Zoneko', jp: 'ゾーン猫', kind: 'custom', tell: 'the house cat; minds whatever else you run' },
];

const BY_KIND = new Map(CAST.map((c) => [c.kind, c.sprite]));

/** The character for a kind of agent. Anything unknown gets the house cat. */
export function characterOf(kind: AgentKind): SpriteName {
  return BY_KIND.get(kind) ?? 'zoneko';
}

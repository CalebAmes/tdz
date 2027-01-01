import { useWords } from '../hooks/useTheme.ts';
import './StatusLight.css';

export type LightState = 'busy' | 'idle' | 'waiting' | 'turn' | 'quiet' | 'dead' | 'offline';

const LABELS: Record<LightState, { en: string; jp: string }> = {
  busy: { en: 'RUNNING', jp: '稼働中' },
  idle: { en: 'IDLE', jp: '待機' },
  waiting: { en: 'NEEDS YOU', jp: '応答待ち' },
  turn: { en: 'YOUR TURN', jp: '手番' },
  quiet: { en: 'QUIET', jp: '静か' },
  dead: { en: 'DEAD', jp: '停止' },
  offline: { en: 'OFFLINE', jp: '圏外' },
};

export type StatusLightProps = {
  state: LightState;
  /** true: default label for the state; string: your own text; omitted: just the light */
  label?: boolean | string;
  /** add the Japanese sub-label */
  jp?: boolean;
  className?: string;
};

export function StatusLight({ state, label, jp, className }: StatusLightProps) {
  const words = useWords();
  const text = label === true ? LABELS[state].en : label || null;
  return (
    <span className={['light', 'light--' + state, className ?? ''].filter(Boolean).join(' ')}>
      <span className="light__dot" aria-hidden="true" />
      {text ? <span className="light__label">{words(text)}</span> : <span className="sr-only">{LABELS[state].en}</span>}
      {jp && <span className="light__jp jp">{LABELS[state].jp}</span>}
    </span>
  );
}

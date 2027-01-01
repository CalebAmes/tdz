import { Link as RouterLink } from 'react-router-dom';
import { useFx } from '../hooks/useFx.tsx';
import { useServerLink } from '../hooks/useServerLink.ts';
import { useQuiet, useWords } from '../hooks/useTheme.ts';
import { useIsDesktop } from '../hooks/useMediaQuery.ts';
import { useNow } from '../hooks/useNow.ts';
import { formatClock, formatDuration } from '../format.ts';
import { Misprint } from './Misprint.tsx';
import { StatusLight } from './StatusLight.tsx';
import { UsageStrip } from './usage/UsageSheet.tsx';
import './StatusStrip.css';

function Clock() {
  const now = useNow(1000);
  return <time className="strip__clock mono">{formatClock(now)}</time>;
}

function Uptime({ base, at }: { base: number; at: number }) {
  const now = useNow(1000);
  return <>{formatDuration(base + (now - at) / 1000)}</>;
}

/**
 * The live status line, fed by the server link (health poll + live socket). On desktop it is a thin strip over the
 * main area; on phones it is the top bar and also carries the logo and the usage (on desktop that is in the sidebar).
 */
export function StatusStrip() {
  const link = useServerLink();
  const { calm, toggle } = useFx();
  const desktop = useIsDesktop();
  const quiet = useQuiet();
  const words = useWords();
  const h = link.status === 'online' ? link.health : null;

  return (
    <header className={'strip strip--' + link.status}>
      <RouterLink to="/" className="strip__logo" aria-label="TDZ home">
        <Misprint text="TDZ" />
      </RouterLink>

      {link.status === 'online' && <StatusLight state="busy" label="ONLINE" />}
      {link.status === 'connecting' && <StatusLight state="idle" label="LINKING" />}
      {link.status === 'offline' && <StatusLight state="dead" label="NO SIGNAL" className="strip__nosignal" />}

      <dl className="strip__facts mono">
        <div>
          <dt>{words('HOST')}</dt>
          <dd>{h ? h.hostname : '--'}</dd>
        </div>
        <div>
          <dt>{words('NODE')}</dt>
          <dd>{h ? h.node : '--'}</dd>
        </div>
        <div>
          <dt>{words('UP')}</dt>
          <dd>{h && link.at ? <Uptime base={h.uptime} at={link.at} /> : '--:--:--'}</dd>
        </div>
      </dl>

      <span className="strip__spacer" />
      {!desktop && <UsageStrip />}
      <Clock />
      {!quiet && (
        <button type="button" className="strip__fx" onClick={toggle} aria-pressed={!calm} aria-label="Visual effects" title={calm ? 'Calm mode is on: effects are off' : 'Effects are on'}>
          <span className="strip__fx-label">FX</span>
          <span className="strip__fx-state">{calm ? 'OFF' : 'ON'}</span>
        </button>
      )}
    </header>
  );
}

// The theme of the whole app, on the System page; zen mode has themes of its own beside it (zen/ZenThemes.tsx).
import { THEMES } from '../../../shared/themes.ts';
import type { Theme, ThemeId } from '../../../shared/themes.ts';
import { showTheme, useTheme } from '../hooks/useTheme.ts';
import { isIos } from '../lib/push.ts';
import { useServerSettings } from '../stores/settings.tsx';
import { Choice } from './Choice.tsx';
import { readDeviceFacts } from './signals/device.ts';
import { useToaster } from './Toaster.tsx';
import './ThemeSetting.css';

/** A page in small, in the theme's own colors wherever it stands (styles/themes.css): the city, a title, two sessions, the main button. */
function Preview({ theme }: { theme: Theme }) {
  const round = theme.quiet ? 1.5 : 0;
  return (
    <svg className={'tswatch tswatch--' + theme.id} viewBox="0 0 56 36" width="56" height="36" aria-hidden="true">
      <rect className="tswatch__ground" width="56" height="36" />
      {theme.city && <path className="tswatch__city" d="M0 15V9h5V6h4v5h6V4h3v7h7V8h6v5h5V3h4v7h5V7h6v8z" />}
      <rect className="tswatch__bar" y="15" width="56" height="21" />
      <rect className="tswatch__text" x="5" y="18" width="15" height={theme.quiet ? 1.5 : 3} />
      <rect className="tswatch__main" x="41" y="17" width="10" height={theme.quiet ? 3.5 : 4} rx={round / 2} />
      {[
        { x: 5, state: 'busy' },
        { x: 29, state: 'needs' },
      ].map(({ x, state }) => (
        <g key={state}>
          <rect className="tswatch__card" x={x + 0.25} y="24.25" width="21.5" height="8.5" rx={round} />
          {theme.quiet ? <circle className={'tswatch__' + state} cx={x + 4} cy="28.5" r="1.1" /> : <rect className={'tswatch__' + state} x={x} y="24" width="2" height="9" />}
          <rect className="tswatch__dim" x={x + 7} y="28" width="10" height="1" />
        </g>
      ))}
    </svg>
  );
}

const CHOICES = THEMES.map((theme) => ({
  choice: theme.id,
  label: (
    <>
      <Preview theme={theme} />
      {theme.name}
    </>
  ),
}));

export function ThemeSetting() {
  const { id } = useTheme();
  const { settings, patch } = useServerSettings();
  const { notify } = useToaster();

  // drawn at once; the server keeps it for the other devices
  async function choose(next: ThemeId) {
    const before = id;
    showTheme(next);
    const failure = await patch({ theme: next });
    if (failure === null) return;
    showTheme(before);
    notify(failure);
  }

  const facts = readDeviceFacts();
  return (
    <Choice
      label="Theme"
      hint={facts.standalone && isIos(facts) ? 'The icon on the home screen changes when you add TDZ to it again.' : undefined}
      choices={CHOICES}
      chosen={id}
      onChoose={(next) => void choose(next)}
      disabled={settings === null}
    />
  );
}

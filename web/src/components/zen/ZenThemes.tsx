// The themes of zen mode to choose from: on the System page, and in the terminal's menu in zen mode,
// where the page cannot be reached.
import { chooseZenTheme, useZenTheme } from '../../hooks/useZen.ts';
import { ZEN_THEMES } from '../../lib/zen.ts';
import type { ZenTheme } from '../../lib/zen.ts';
import { Choice } from '../Choice.tsx';
import './ZenThemes.css';

/** A theme's ground with its accent on it, in its own colors wherever it stands (styles/zen-themes.css). */
const Swatch = ({ id }: { id: ZenTheme }) => <span className={'zswatch zswatch--' + id} aria-hidden="true" />;

const CHOICES = ZEN_THEMES.map(({ id, name }) => ({
  choice: id,
  label: (
    <>
      <Swatch id={id} />
      {name}
    </>
  ),
}));

export const ZenThemeSetting = () => <Choice label="Zen theme" hint="Only zen mode, on this device." choices={CHOICES} chosen={useZenTheme()} onChoose={chooseZenTheme} tiles />;

/** In a menu. It stays open, to compare them. */
export function ZenThemeRow() {
  const chosen = useZenTheme();
  return (
    <div className="zthemes" role="group" aria-label="Zen theme">
      {ZEN_THEMES.map(({ id, name }) => (
        <button key={id} type="button" className="zthemes__one" aria-pressed={chosen === id} onClick={() => chooseZenTheme(id)}>
          <Swatch id={id} />
          {name}
        </button>
      ))}
    </div>
  );
}

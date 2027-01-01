import { useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { iconFolder } from '../../../shared/themes.ts';
import { useHealth } from '../hooks/useHealth.tsx';
import { useIsDesktop } from '../hooks/useMediaQuery.ts';
import { useTheme } from '../hooks/useTheme.ts';
import { useToggleZen, useZenOffered } from '../hooks/useZen.ts';
import { useDevicePref, writeDevicePref } from '../lib/devicePrefs.ts';
import { hasCommandKey, useCommandKey } from '../lib/shortcuts.ts';
import { Misprint } from './Misprint.tsx';
import { Sprite } from './Sprite.tsx';
import { UsageWidget } from './usage/UsageWidget.tsx';
import './NavBar.css';

export type NavItem = { to: string; label: string; jp: string; icon: ReactNode };

// 24x24 line icons, drawn on the pixel grid so they stay crisp
const icon = (d: string) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
    <path d={d} />
  </svg>
);

export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Zone', jp: 'ゾーン', icon: icon('M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM12 9v6M9 12h6') },
  { to: '/sessions', label: 'Sessions', jp: 'セッション', icon: icon('M3 5h18v14H3zM7 10l3 2.5L7 15M12.5 15H17') },
  { to: '/agents', label: 'Agents', jp: 'エージェント', icon: icon('M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4') },
  { to: '/archive', label: 'Archive', jp: 'アーカイブ', icon: icon('M4 4h16v5H4zM6 9v11h12V9M10 13h4') },
  { to: '/system', label: 'System', jp: 'システム', icon: icon('M4 7h9M17 7h3M4 17h3M11 17h9M13 4v6h4V4zM7 14v6h4v-6z') },
];

// a window with its left column, and the way that column will move
const COLLAPSE_ICON = icon('M3 4h18v16H3zM9 4v16M16 9l-3 3 3 3');
// the corners of a screen with nothing else on it
const ZEN_ICON = icon('M4 9V5h4M16 5h4v4M20 15v4h-4M8 19H4v-4');
const EXPAND_ICON = icon('M3 4h18v16H3zM9 4v16M14 9l3 3-3 3');

/**
 * Main navigation: a sidebar on desktop, a bottom tab bar on phones (see NavBar.css). The sidebar
 * folds to a rail of icons (its button, or Cmd+B) and stays that way on this device.
 */
export function NavBar() {
  // the running server's own version: nothing here to edit when a phase ends
  const version = useHealth().health?.version;
  const desktop = useIsDesktop();
  const collapsed = useDevicePref('tdz.nav.collapsed') === '1';
  const toggle = () => writeDevicePref('tdz.nav.collapsed', collapsed ? null : '1');
  useCommandKey('b', desktop ? toggle : null);
  const theme = useTheme();
  const zenOffered = useZenOffered();
  const toggleZen = useToggleZen();

  // On <html>, because --sidebar-w (tokens.css) depends on it and is read from there (estimate.ts);
  // before the paint, so a reload does not show the wide sidebar first.
  useLayoutEffect(() => {
    if (collapsed) document.documentElement.dataset['nav'] = 'rail';
    else delete document.documentElement.dataset['nav'];
  }, [collapsed]);

  return (
    <nav className="nav" aria-label="Main">
      <div className="nav__brand">
        {theme.quiet ? <img className="nav__mark" src={iconFolder(theme.id) + 'favicon.png'} width={30} height={30} alt="" /> : <Sprite state="idle" scale={collapsed ? 1 : 2} />}
        <div className="nav__words">
          <div className="nav__logo">
            <Misprint text="TDZ" />
          </div>
          {!theme.quiet && <div className="nav__sub">Temporal Dead Zone</div>}
        </div>
      </div>
      <ul className="nav__list">
        {NAV_ITEMS.map((item) => (
          <li key={item.to}>
            <NavLink to={item.to} end={item.to === '/'} className={({ isActive }) => 'nav__link' + (isActive ? ' is-active' : '')}>
              <span className="nav__icon">{item.icon}</span>
              <span className="nav__label">{item.label}</span>
              <span className="nav__jp jp" aria-hidden="true">
                {item.jp}
              </span>
            </NavLink>
          </li>
        ))}
      </ul>
      {desktop && <UsageWidget />}
      <div className="nav__foot mono">
        <button
          type="button"
          className="nav__toggle"
          onMouseDown={(e) => e.preventDefault() /* a click leaves the focus in the terminal */}
          onClick={toggle}
          aria-label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'}
          aria-keyshortcuts={hasCommandKey() ? 'Meta+B' : undefined}
        >
          {collapsed ? EXPAND_ICON : COLLAPSE_ICON}
          <span className="nav__tip" aria-hidden="true">
            {collapsed ? 'Expand' : 'Collapse'} {hasCommandKey() && <kbd>⌘B</kbd>}
          </span>
        </button>
        {zenOffered && (
          <button type="button" className="nav__toggle nav__zen" onMouseDown={(e) => e.preventDefault()} onClick={toggleZen} aria-label="Zen mode" aria-keyshortcuts={hasCommandKey() ? 'Meta+.' : undefined}>
            {theme.quiet ? (
              ZEN_ICON
            ) : (
              <span className="nav__zen-mark" lang="ja" aria-hidden="true">
                禅
              </span>
            )}
            <span className="nav__tip" aria-hidden="true">
              Zen mode {hasCommandKey() && <kbd>⌘.</kbd>}
            </span>
          </button>
        )}
        <span className="nav__version" title="TDZ version">{version ? 'v' + version : 'v—'}</span>
        <span className="nav__edition jp" aria-hidden="true">
          夜版
        </span>
      </div>
    </nav>
  );
}

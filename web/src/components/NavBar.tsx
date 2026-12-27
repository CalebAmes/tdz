import { NavLink } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useHealth } from '../hooks/useHealth.tsx';
import { Misprint } from './Misprint.tsx';
import { Sprite } from './Sprite.tsx';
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

/** Main navigation: a sidebar on desktop, a bottom tab bar on phones (see NavBar.css). */
export function NavBar() {
  // the running server's own version: nothing here to edit when a phase ends
  const version = useHealth().health?.version;
  return (
    <nav className="nav" aria-label="Main">
      <div className="nav__brand">
        <Sprite state="idle" scale={2} />
        <div>
          <div className="nav__logo">
            <Misprint text="TDZ" />
          </div>
          <div className="nav__sub">Temporal Dead Zone</div>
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
      <div className="nav__foot mono">
        <span title="TDZ version">{version ? 'v' + version : 'v—'}</span>
        <span className="jp" aria-hidden="true">
          夜版
        </span>
      </div>
    </nav>
  );
}

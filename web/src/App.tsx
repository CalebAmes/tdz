import { Suspense, lazy, useEffect } from 'react';
import { Navigate, Route, Routes, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { FxProvider } from './hooks/useFx.tsx';
import { HealthProvider } from './hooks/useHealth.tsx';
import { NEW_SESSION_PATH } from './hooks/useNewSessionLink.ts';
import type { NewSessionRouteState } from './hooks/useNewSessionLink.ts';
import { SessionsProvider } from './stores/sessions.tsx';
import { SettingsProvider } from './stores/settings.tsx';
import { AgentsProvider } from './stores/agents.tsx';
import { useIsDesktop } from './hooks/useMediaQuery.ts';
import { noteSession, placeInZen, useToggleZen, useZen, useZenOffered, useZenPicking } from './hooks/useZen.ts';
import { useQuiet } from './hooks/useTheme.ts';
import { useCommandKey } from './lib/shortcuts.ts';
import { ZenPicker } from './components/zen/ZenPicker.tsx';
import { useCurrentPageTitle } from './hooks/usePageTitle.ts';
import { Background } from './components/Background.tsx';
import { TitleCard } from './components/TitleCard.tsx';
import { NAV_ITEMS, NavBar } from './components/NavBar.tsx';
import { AddAccountDialog } from './components/accounts/AddAccountDialog.tsx';
import { NewSessionDialog } from './components/new-session/NewSessionDialog.tsx';
import { StatusStrip } from './components/StatusStrip.tsx';
import { ToastProvider } from './components/Toaster.tsx';
import { SignalWatcher } from './components/signals/SignalWatcher.tsx';
import { Zone } from './pages/Zone.tsx';
import { Sessions } from './pages/Sessions.tsx';
import { Agents } from './pages/Agents.tsx';
import { AgentPage } from './pages/AgentPage.tsx';

// The editor (CodeMirror) is a good part of the app's code and only editor pages need it: load it on demand.
const AgentFilePage = lazy(() => import('./pages/AgentFilePage.tsx').then((m) => ({ default: m.AgentFilePage })));
import { Archive } from './pages/Archive.tsx';
import { System } from './pages/System.tsx';

/** Routes that are an editor: laid out like a terminal (see `inEditor` below). */
const EDITOR_ROUTES = ['/agents/edit', '/archive/edit/*'];
/** Routes that are an ordinary page on desktop but take the whole screen on a phone (no bars): a document of the Archive being read. */
const SOLO_ROUTES = ['/archive/:source/:first/*'];

/** "/sessions/abc" -> "/sessions": the part of the path that names the page. */
const sectionOf = (pathname: string) => '/' + (pathname.split('/')[1] ?? '');

export function App() {
  const location = useLocation();
  const navigate = useNavigate();

  // The new-session dialog is a route drawn over another page: the one it was opened from,
  // or the Sessions page when the address was opened directly.
  const creating = location.pathname === NEW_SESSION_PATH;
  const background = (location.state as NewSessionRouteState | null)?.background;
  const asked = creating ? (background ?? { pathname: '/sessions', search: '', hash: '' }) : location;

  // Zen mode has the sessions only. However another page's address is come by (a link, a notification,
  // Back), the sessions are drawn for it at once, and the address follows.
  const zen = useZen();
  const quiet = useQuiet();
  const picking = useZenPicking();
  const toggleZen = useToggleZen();
  useCommandKey('.', useZenOffered() ? toggleZen : null);
  const instead = zen ? placeInZen(asked.pathname) : null;
  const pageLocation = instead === null ? asked : { pathname: instead, search: '', hash: '' };
  useEffect(() => {
    if (instead !== null && !creating) navigate(instead, { replace: true });
  }, [instead, creating, navigate]);
  const section = sectionOf(pageLocation.pathname);

  // A single session's terminal: it gets the whole window below the bars on desktop and the
  // whole screen on a phone (base.css hides the bars there).
  const inSessions = section === '/sessions';
  const openSession = matchPath('/sessions/:id', pageLocation.pathname);
  const oneSession = openSession !== null;
  const openId = openSession?.params.id ?? null;
  useEffect(() => {
    if (inSessions) noteSession(openId);
  }, [inSessions, openId]);
  // An editor is laid out like a terminal: the whole content pane on desktop, the whole screen
  // on a phone.
  const inEditor = EDITOR_ROUTES.some((route) => matchPath(route, pageLocation.pathname) !== null);
  const solo = inEditor || SOLO_ROUTES.some((route) => matchPath(route, pageLocation.pathname) !== null);
  const desktop = useIsDesktop();

  // The tab is named after the section, and after the one thing on screen when a page names it
  // (usePageTitle): "Deploy — Archive · TDZ". SignalWatcher writes it, with the count of sessions
  // that need the person in front.
  const pageTitle = useCurrentPageTitle();
  const item = NAV_ITEMS.find((n) => n.to === section);
  const place = item && item.to !== '/' ? item.label : null;
  const title = pageTitle !== null ? pageTitle + ' — ' + (place ? place + ' · TDZ' : 'TDZ') : place ? 'TDZ // ' + place : 'TDZ — Temporal Dead Zone';

  return (
    <FxProvider>
      <HealthProvider>
        <ToastProvider>
          <SessionsProvider>
            <SettingsProvider>
              <AgentsProvider>
                <SignalWatcher title={title} openSessionId={openId} />
                <div className={'app' + (inSessions || inEditor ? ' app--fill' : '') + (oneSession || solo ? ' app--one-session' : '')}>
                  {!zen && <Background city={section !== '/' || quiet} covered={(oneSession || solo) && !desktop} />}
                  {!zen && <NavBar />}
                  <div className="app__main">
                    {!zen && <StatusStrip />}
                    <main className="app__content">
                      {/* the key restarts the page-in animation when the page changes, not when a session is picked */}
                      <div className="page" key={section}>
                        <Routes location={pageLocation}>
                          <Route path="/" element={<Zone />} />
                          <Route path="/sessions/:id?" element={<Sessions dialogOpen={creating} />} />
                          <Route path="/agents" element={<Agents />} />
                          <Route
                            path="/agents/edit"
                            element={
                              <Suspense fallback={<p className="mono dim cursor">loading editor</p>}>
                                <AgentFilePage />
                              </Suspense>
                            }
                          />
                          <Route path="/agents/view" element={<AgentPage />} />
                          <Route path="/archive/*" element={<Archive />} />
                          <Route path="/system" element={<System />} />
                          <Route path="*" element={<Navigate to="/" replace />} />
                        </Routes>
                      </div>
                    </main>
                  </div>
                  <TitleCard />
                  <AddAccountDialog />
                  {creating && <NewSessionDialog onClose={() => (background ? navigate(-1) : navigate('/sessions', { replace: true }))} />}
                  {picking && <ZenPicker /> /* (last: over any other dialog) */}
                </div>
              </AgentsProvider>
            </SettingsProvider>
          </SessionsProvider>
        </ToastProvider>
      </HealthProvider>
    </FxProvider>
  );
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Session } from '../../../../shared/api.ts';
import { sessionLabel } from '../../../../shared/session-name.ts';
import { getTmux, getTmuxPane } from '../../api.ts';
import { useIsDesktop, useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { usePageTitle } from '../../hooks/usePageTitle.ts';
import { useSessionActions } from '../../hooks/useSessionActions.ts';
import { usePlain } from '../../hooks/useTheme.ts';
import { useZen } from '../../hooks/useZen.ts';
import { insetFrom, takeOrigin } from '../../lib/openFrom.ts';
import { deriveDisplay, describeEnding, detachedReason, endedInTmuxWithoutCode, isTmuxDetached } from '../../lib/sessionState.ts';
import { plainWords } from '../../lib/words.ts';
import { useSession, useSessions } from '../../stores/sessions.tsx';
import { Button } from '../Button.tsx';
import { SignInGuide, SignInResult } from '../accounts/SignInGuide.tsx';
import { ReopenButton, StaysNotice, SwitchNotice, useSwitchVeil } from '../accounts/SwitchAccount.tsx';
import { copyText } from '../archive/copyText.ts';
import { characterOf } from '../characters.ts';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { DeleteWarning } from '../SessionCard.tsx';
import { endingLook, lookOf } from '../sessionLook.ts';
import type { SessionLook } from '../sessionLook.ts';
import { Sprite } from '../Sprite.tsx';
import { useToaster } from '../Toaster.tsx';
import { useTmuxPrefix } from '../tmux/useTmuxPrefix.ts';
import { SelectSheet } from './SelectSheet.tsx';
import type { SelectSheetProps } from './SelectSheet.tsx';
import { SessionDock } from './SessionDock.tsx';
import { SessionHeader } from './SessionHeader.tsx';
import { TerminalPane } from './TerminalPane.tsx';
import type { TermExit, TermState } from './attach.ts';
import { moveComposeDraft } from './compose/useComposeDraft.ts';
import { useDockPrefs } from './dockPrefs.ts';
import { tidyText } from './selectText.ts';
import { useAttachedTerminal } from './useAttachedTerminal.ts';
import { useDirectTyping } from './useDirectTyping.ts';
import { useTermFontSize } from './useTermFontSize.ts';
import './SessionView.css';

export type SessionViewProps = {
  sessionId: string;
  /** Phone: shows a back button in the header. */
  onBack?: () => void;
  /** Where to go when this session is deleted (or turns out not to exist). */
  listPath: string;
};

const ENDING_WORD = { done: 'EXITED', stopped: 'STOPPED', killed: 'KILLED', failed: 'EXITED' } as const;

/** How long the note stays that a program copied something, and the button when the browser wants a click for it. */
const COPIED_MS = 1500;
const OFFERED_MS = 12_000;

/**
 * The banner under an ended session's final screen: "EXITED · code 3", "STOPPED · SIGHUP",
 * "STOPPED · code 130 · Ctrl-C" — the plain word first, then exactly what the system reported.
 */
function exitLine(session: Session | undefined, exit: TermExit | null): { text: string; look: SessionLook } {
  if (session?.status === 'lost') return { text: 'LOST · host vanished', look: lookOf(deriveDisplay(session, Date.now())) };
  // a tmux client that let go: nothing ended, so no code or signal to report — but what its agent says it needs is still heard
  if (session && isTmuxDetached(session)) {
    const display = deriveDisplay(session, Date.now());
    const said = display.state === 'detached' ? '' : ' · ' + display.label;
    return { text: 'DETACHED · still running in tmux' + said, look: { ...lookOf(display), tone: 'detached' } };
  }
  // started inside tmux, which could not say how the command ended: it ran, so not "could not start"
  if (session && endedInTmuxWithoutCode(session)) return { text: 'EXITED · exit code not known', look: endingLook('done') };
  const exitCode = exit ? exit.exitCode : (session?.exitCode ?? null);
  const signal = exit ? exit.signal : (session?.signal ?? null);
  const end = describeEnding(exitCode, signal);
  const reported = signal ? signal : exitCode === null ? (session ? 'could not start' : '') : 'code ' + exitCode;
  const text = [ENDING_WORD[end.ending], reported, signal || exitCode === null ? '' : end.detail].filter(Boolean).join(' · ');
  return { text, look: endingLook(end.ending) };
}

/** Why the input bars cannot send right now, or null when they can. */
function blockedReason(state: TermState | null, ended: boolean): string | null {
  if (ended) return ''; // the exit banner says so; the draft stays and goes with a restart
  if (state?.stale) return ''; // the terminal says it is reconnecting, over its last screen
  if (state?.link === 'reconnecting') return 'Reconnecting · draft kept';
  if (state?.link !== 'open' || !state.synced) return ''; // attaching: the terminal's veil says so
  return null;
}

/** One session on screen: header, live terminal, input bars, and the banner once it has ended. */
export function SessionView(props: SessionViewProps) {
  // A session that comes back under the same id (a tmux session attached again after the
  // fallback "detached") gets a terminal made anew: one that has ended does not reconnect.
  // Whoever brought it back — RE-ATTACH here, its row in the TMUX list, another device — it shows
  // as the session going from ended to running, so that is what is watched.
  const session = useSession(props.sessionId);
  const running = session === undefined ? null : session.status === 'running' || session.status === 'starting';
  const [life, setLife] = useState({ count: 0, running });
  // (state adjusted while rendering, as React has it for "when this value changes": no frame is drawn with the old terminal)
  if (running !== null && running !== life.running) setLife({ count: life.count + (life.running === false && running ? 1 : 0), running });
  return <AttachedSession key={life.count} {...props} />;
}

function AttachedSession({ sessionId, onBack, listPath }: SessionViewProps) {
  const session = useSession(sessionId);
  const { link: listLink } = useSessions();
  usePageTitle(session ? sessionLabel(session) : null); // several tabs, each on a session of its own, are told apart too
  const navigate = useNavigate();
  const actions = useSessionActions();
  const { fontSize, bump, scale } = useTermFontSize();
  const { boxRef, state, handle } = useAttachedTerminal(sessionId, fontSize, { onPinch: scale, onHold: (x, y) => openSelect({ x, y }), onPastTop: offerHistory, onCopyKey: () => void copy(), onOffer: (text) => void takeOffer(text) });
  const { notify, show } = useToaster();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [selecting, setSelecting] = useState<Pick<SelectSheetProps, 'text' | 'spot' | 'fuller'> | null>(null);
  const zen = useZen();
  const plain = usePlain();
  const desktop = useIsDesktop() || zen;
  const dock = useDockPrefs(desktop);
  const view = useRef<HTMLElement>(null);
  /** Its terminal was kept in the background: it is simply there again, nothing unfolds. */
  const [back] = useState(state !== null);

  // Opening: the view unfolds from the card or row that was pressed (SessionView.css). Looks
  // only: the terminal attaches and takes input at once, whatever the animation is doing.
  useLayoutEffect(() => {
    const el = view.current;
    const from = takeOrigin();
    if (!el || !from) return;
    const [top, right, bottom, left] = insetFrom(el.getBoundingClientRect(), from);
    el.style.setProperty('--open-from', 'inset(' + top + 'px ' + right + 'px ' + bottom + 'px ' + left + 'px)');
  }, []);

  // With a real keyboard the terminal takes the focus as soon as it shows the session.
  // Not on touch screens: focusing there pops the on-screen keyboard uninvited.
  const touchFirst = useMediaQuery('(pointer: coarse)');
  const focused = useRef(false);
  // (stale: back from the background, and what is typed waits for the connection)
  const shown = state?.synced === true || state?.stale === true;
  useLayoutEffect(() => {
    if (shown && !touchFirst && !focused.current) {
      focused.current = true;
      handle.current?.focus();
    }
  }, [shown, touchFirst, handle]);

  // A follower that is left alone with the session takes the size. The viewer count comes from
  // the live session list; a stale list (link down) must not trigger it.
  const viewers = listLink === 'live' ? session?.viewers : undefined;
  const following = state?.following === true;
  useEffect(() => {
    if (viewers !== undefined) handle.current?.noteViewers(viewers);
  }, [viewers, following, handle]);

  // The session was in the server's list and now is not: someone deleted it elsewhere. (The
  // terminal socket says the same with its close code, but an ended session's socket may
  // already be closed.) Either way its remains are not shown as if it still existed.
  const wasListed = useRef(false);
  if (session) wasListed.current = true;
  const deleted = state?.link === 'unknown-session' || (wasListed.current && !session && listLink === 'live');

  // A window onto a tmux session leaves the list when it is detached (or its tmux session
  // ends): that is no loss to report as "no such session" — back to the list, with a word
  // about what became of the tmux session.
  const lastKnown = useRef(session);
  if (session) lastKnown.current = session;
  const leftTmux = deleted ? (lastKnown.current?.tmux?.role === 'attach' ? lastKnown.current.tmux.name : null) : null;
  useEffect(() => {
    if (leftTmux === null) return;
    getTmux()
      .then((tmux) => tmux.sessions.some((s) => s.name === leftTmux))
      .catch(() => null)
      .then((alive) => notify(alive === false ? 'The tmux session ' + leftTmux + ' has ended' : 'Detached from ' + leftTmux + (alive ? ' — it keeps running in tmux' : ''), 'info'));
    navigate(listPath, { replace: true });
  }, [leftTmux, listPath, navigate, notify]);

  const ended = !deleted && (state?.exit != null || (session !== undefined && session.status !== 'running' && session.status !== 'starting'));
  const exit = ended ? exitLine(session, state?.exit ?? null) : null;

  /** The account it is being opened again in, right now. */
  const switchingTo = useSwitchVeil(session);
  const notSwitched = session?.switching?.phase === 'failed';
  const detached = session !== undefined && isTmuxDetached(session);
  const exitText = notSwitched ? 'NOT SWITCHED' : (exit?.text ?? '');
  const inTmux = session?.tmux != null;
  const tmuxPrefix = useTmuxPrefix(inTmux && !ended);
  const attached = state !== null;
  useEffect(() => {
    if (attached) handle.current?.setTmux(inTmux ? { prefix: tmuxPrefix } : null);
  }, [attached, inTmux, tmuxPrefix, handle]);

  const typing = useDirectTyping(handle, state, touchFirst && dock.keys);

  // The compose box grows over the terminal rather than resizing it (see cursorInView.ts).
  const onGrow = useCallback((px: number) => view.current?.style.setProperty('--compose-grow', px + 'px'), []);

  /** The terminal's text to select from; `press`: opened by a long press there. A tmux client has only the visible screen, so tmux is asked for the rest meanwhile. */
  function openSelect(press?: { x: number; y: number }) {
    const term = handle.current;
    if (!term || state?.link === 'unknown-session' || state?.link === 'refused') return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // a phone's keyboard goes: room to read; with a real one, what is copied is this text's
    const fuller = inTmux && !ended ? getTmuxPane(sessionId).then((pane) => tidyText(pane.text)).catch(() => null) : undefined;
    setSelecting({ ...term.getText(press), fuller });
  }

  async function restart() {
    setRestarting(true);
    const fresh = await actions.restart(sessionId);
    setRestarting(false);
    if (!fresh) return;
    if (fresh.id === sessionId) return; // attached to its tmux session again: the same session, running — SessionView gives it a fresh terminal
    moveComposeDraft(sessionId, fresh.id);
    navigate('/sessions/' + fresh.id, { replace: true });
  }
  async function remove() {
    setConfirmingDelete(false);
    if (await actions.remove(sessionId)) navigate(listPath, { replace: true });
  }

  const focusTerminal = () => touchFirst || handle.current?.focus();

  async function copy() {
    if (!(await copyText(handle.current?.getSelection() ?? ''))) notify('Could not copy: the browser did not allow it');
    focusTerminal();
  }

  /** What a program put on the clipboard. Browsers differ in when they let a page do that: Safari only in a click, so then there is one to make. */
  async function takeOffer(text: string | null) {
    if (text === null) return notify('Too long for the clipboard: not copied');
    const copied = () => show({ key: 'offer', tone: 'info', text: 'Copied', ms: COPIED_MS });
    if (await copyText(text)) return copied();
    const again = async () => {
      if (await copyText(text)) copied();
      else notify('Could not copy: the browser did not allow it');
      focusTerminal();
    };
    show({ key: 'offer', tone: 'info', text: 'Your browser copies this only on a click', action: { label: 'Copy', onSelect: () => void again() }, ms: OFFERED_MS });
  }

  /** Selecting reached the top of the screen; what is above it is in tmux's history. */
  function offerHistory(x: number, y: number) {
    show({ key: 'history', tone: 'info', text: 'To select from further up, open the history as text', action: { label: 'Open', onSelect: () => openSelect({ x, y }) } });
  }

  return (
    <section className={'sview' + (back ? ' sview--back' : '') + (typing?.active ? ' sview--typing' : '') + (dock.keys && dock.compose && !ended && !deleted ? ' sview--two-bars' : '')} aria-label={session ? 'Session ' + sessionLabel(session) : 'Session'} ref={view}>
      {session ? (
        <SessionHeader
          session={session}
          fontSize={fontSize}
          onFontSize={bump}
          onCopy={state?.hasSelection ? () => void copy() : undefined}
          dock={{
            ...dock,
            toggle(bar) {
              dock.toggle(bar);
              if (!touchFirst) handle.current?.focus(); // a keyboard keeps typing into the terminal
            },
          }}
          onBack={onBack}
          onSelectText={() => openSelect()}
          onRestart={() => void restart()}
          onDelete={() => setConfirmingDelete(true)}
        />
      ) : (
        <header className="shead">
          {onBack && (
            <button type="button" className="shead__back" onClick={onBack} aria-label="Back to sessions">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
                <path d="M14 6l-6 6 6 6" />
              </svg>
            </button>
          )}
          <span className="shead__path mono">session {sessionId}</span>
        </header>
      )}

      {session?.signIn && !ended && !deleted && <SignInGuide session={session} />}
      {session && !ended && !deleted && <SwitchNotice session={session} />}
      {session && !ended && !deleted && <StaysNotice session={session} />}
      <TerminalPane
        switchingTo={switchingTo}
        boxRef={boxRef}
        state={state}
        deleted={deleted}
        character={session && characterOf(session.agent)}
        onJumpToBottom={() => handle.current?.scrollToBottom()}
        onTakeOver={() => {
          handle.current?.claimSize();
          handle.current?.focus();
        }}
        missingAction={
          <Button variant="primary" onClick={() => navigate(listPath, { replace: true })}>
            Back to sessions
          </Button>
        }
      />

      {exit && session?.signIn && <SignInResult session={session} listPath={listPath} />}
      {exit && !session?.signIn && (
        <div className={'sview__exit' + (exit.look.tone === 'done' || exit.look.tone === 'detached' ? ' sview__exit--calm' : '')} role="status">
          <Sprite character={session && characterOf(session.agent)} state={exit.look.sprite} scale={1} paused />
          <span className="sview__exit-text">{plain ? plainWords(exitText) : exitText}</span>
          <span className="sview__exit-note">{notSwitched ? session.switching?.reason + ' The conversation is kept.' : (detached && session && detachedReason(session.lastLine)) || (zen ? '' : detached ? 'what it showed last · read only' : 'final screen · read only')}</span>
          {notSwitched ? (
            <span className="sview__exit-actions">
              <Button size="sm" variant="danger" onClick={() => setConfirmingDelete(true)}>
                Delete
              </Button>
              <ReopenButton session={session} />
            </span>
          ) : detached ? (
            // nothing ended: first what brings it back; forgetting it comes after, and says what it does not do
            <span className="sview__exit-actions">
              <Button size="sm" variant="primary" onClick={() => void restart()} disabled={!session} busy={restarting}>
                Re-attach
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(true)} disabled={!session}>
                Delete
              </Button>
            </span>
          ) : (
            <span className="sview__exit-actions">
              <Button size="sm" variant="danger" onClick={() => setConfirmingDelete(true)} disabled={!session}>
                Delete
              </Button>
              <Button size="sm" variant="primary" onClick={() => void restart()} disabled={!session} busy={restarting}>
                Restart
              </Button>
            </span>
          )}
        </div>
      )}

      {!deleted && !(ended && session?.signIn) && (
        <SessionDock
          sessionId={sessionId}
          agent={session?.agent ?? 'the session'}
          handle={handle}
          showKeys={dock.keys}
          showCompose={dock.compose}
          blocked={switchingTo !== null ? '' : blockedReason(state, ended)}
          ended={ended}
          typing={typing}
          enterSends={!touchFirst}
          onGrow={onGrow}
          onSelectText={() => openSelect()}
          tmux={session?.tmux ? { prefix: tmuxPrefix, role: session.tmux.role } : undefined}
        />
      )}

      {selecting !== null && <SelectSheet {...selecting} fontSize={fontSize} onClose={() => {
            setSelecting(null);
            focusTerminal();
          }} />}

      {confirmingDelete && session && (
        <ConfirmDialog title="Delete session" confirmLabel="Delete" onCancel={() => setConfirmingDelete(false)} onConfirm={() => void remove()}>
          <DeleteWarning session={session} tmuxName={detached ? session.tmux?.name : undefined} />
        </ConfirmDialog>
      )}
    </section>
  );
}

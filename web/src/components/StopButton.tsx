import { useEffect, useState } from 'react';
import { useNow } from '../hooks/useNow.ts';
import { useSessionActions } from '../hooks/useSessionActions.ts';
import { useSessions } from '../stores/sessions.tsx';
import { Button } from './Button.tsx';
import type { ButtonProps } from './Button.tsx';
import './StopButton.css';

/** A polite stop gets this long before the button turns into KILL (the host itself escalates after 3 s steps). */
const KILL_OFFER_MS = 3000;
/** An unanswered "Stop?" goes back to the plain button after this long. */
const ASK_MS = 5000;

/** Which of the three faces the stop control shows for a running session right now. */
export function useStopPhase(sessionId: string): 'stop' | 'stopping' | 'kill' {
  const { stopRequestedAt } = useSessions();
  const now = useNow(500);
  const requested = stopRequestedAt.get(sessionId);
  if (requested === undefined) return 'stop';
  return now - requested < KILL_OFFER_MS ? 'stopping' : 'kill';
}

/** True for a few seconds after ask() was called: the "are you sure?" step of a stop. */
export function useStopQuestion(): { asking: boolean; ask: () => void; dismiss: () => void } {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setAsking(false), ASK_MS);
    return () => window.clearTimeout(timer);
  }, [asking]);
  return { asking, ask: () => setAsking(true), dismiss: () => setAsking(false) };
}

export type StopButtonProps = {
  sessionId: string;
  /** for the accessible labels */
  sessionName: string;
  size?: ButtonProps['size'];
  /**
   * Ask "Stop?" in place before stopping. For places where the button sits among others and a
   * stray tap would end an agent's work (dashboard cards); not needed in the terminal header.
   */
  confirm?: boolean;
  /**
   * The session is a window onto a tmux session that was there before (Session.tmux.role
   * "attach"): stopping it only detaches, and the button says so.
   */
  detaches?: boolean;
};

/** The words of the stop control: STOP for a session TDZ runs, DETACH for one that only looks at a tmux session. */
export function stopWords(detaches: boolean) {
  return detaches
    ? { verb: 'Detach', doing: 'Detaching', question: 'Detach?', title: 'Detach from the tmux session; it keeps running', no: 'No, stay attached to ', yes: 'Yes, detach from ' }
    : { verb: 'Stop', doing: 'Stopping', question: 'Stop?', title: 'Ask the agent to stop (hang-up, then terminate)', no: 'No, keep running ', yes: 'Yes, stop ' };
}

/**
 * STOP for a running session. Asks politely first; when the session is still running a few
 * seconds later the same button offers KILL.
 */
export function StopButton({ sessionId, sessionName, size = 'sm', confirm = false, detaches = false }: StopButtonProps) {
  const actions = useSessionActions();
  const words = stopWords(detaches);
  const phase = useStopPhase(sessionId);
  const question = useStopQuestion();

  if (phase === 'stopping') {
    return (
      <Button size={size} variant="danger" busy>
        {words.doing}
      </Button>
    );
  }
  if (phase === 'kill') {
    return (
      <Button size={size} variant="danger" onClick={() => void actions.kill(sessionId)} title="Still running: kill it now" aria-label={'Kill ' + sessionName + ' now'}>
        Kill
      </Button>
    );
  }
  if (question.asking) {
    // The question stands where the button was and "No" comes before "Yes", so a double tap
    // on the old spot cannot confirm by accident.
    return (
      <span className="stopask" role="group" aria-label={words.verb + ' ' + sessionName + '?'}>
        <span className="stopask__q">{words.question}</span>
        <Button size={size} variant="ghost" onClick={question.dismiss} aria-label={words.no + sessionName}>
          No
        </Button>
        <Button
          size={size}
          variant="danger"
          onClick={() => {
            question.dismiss();
            void actions.stop(sessionId);
          }}
          aria-label={words.yes + sessionName}
        >
          Yes
        </Button>
      </span>
    );
  }
  return (
    <Button
      size={size}
      variant="danger"
      onClick={() => (confirm ? question.ask() : void actions.stop(sessionId))}
      title={words.title}
      aria-label={words.verb + (detaches ? ' from ' : ' ') + sessionName}
    >
      {words.verb}
    </Button>
  );
}

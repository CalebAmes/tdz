import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { attachTerminal } from './attach.ts';
import type { TermHandle, TermState } from './attach.ts';

export type AttachedTerminal = {
  /** Put this on the element the terminal should fill. */
  mountRef: RefObject<HTMLDivElement | null>;
  /** Null until the terminal exists. */
  state: TermState | null;
  handle: RefObject<TermHandle | null>;
};

/**
 * Attaches a terminal to a session for as long as the calling component is mounted.
 * Everything (socket, observers, xterm) is released on unmount; under React StrictMode's
 * mount-unmount-mount the first attach is disposed before it ever opens a socket.
 */
export function useAttachedTerminal(sessionId: string, fontSize: number, onPinch: (scale: number) => void, onHold: (x: number, y: number) => void): AttachedTerminal {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const handle = useRef<TermHandle | null>(null);
  const [state, setState] = useState<TermState | null>(null);
  const initialFontSize = useRef(fontSize);
  const gestures = useRef({ onPinch, onHold });
  gestures.current = { onPinch, onHold };

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const attached = attachTerminal(mount, { sessionId, fontSize: initialFontSize.current, onState: setState, onPinch: (scale) => gestures.current.onPinch(scale), onHold: (x, y) => gestures.current.onHold(x, y) });
    handle.current = attached;
    return () => {
      handle.current = null;
      attached.dispose();
      setState(null);
    };
  }, [sessionId]);

  useEffect(() => {
    initialFontSize.current = fontSize;
    handle.current?.setFontSize(fontSize);
  }, [fontSize]);

  return { mountRef, state, handle };
}

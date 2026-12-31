import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { attachTerminal } from './attach.ts';
import type { TermHandle, TermState, TermViewer } from './attach.ts';
import { keptTerminals } from './keptTerminals.ts';

export type AttachedTerminal = {
  /** Put this on the element the terminal should fill. */
  boxRef: RefObject<HTMLDivElement | null>;
  /** Null until the terminal exists. */
  state: TermState | null;
  handle: RefObject<TermHandle | null>;
};

/**
 * Attaches a terminal to a session for as long as the calling component is mounted. After that
 * keptTerminals.ts has it: it stays attached in the background, or everything (socket, observers,
 * xterm) is released. A session whose terminal is still there gets that one, before the first paint.
 * Under React StrictMode's mount-unmount-mount the first attach is disposed before it ever opens a socket.
 */
export function useAttachedTerminal(sessionId: string, fontSize: number, on: Omit<TermViewer, 'onState'>): AttachedTerminal {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const handle = useRef<TermHandle | null>(null);
  const [state, setState] = useState<TermState | null>(() => keptTerminals.peek(sessionId)?.state() ?? null);
  const initialFontSize = useRef(fontSize);
  const latest = useRef(on);
  latest.current = on;

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const attached = keptTerminals.take(sessionId) ?? attachTerminal({ sessionId, fontSize: initialFontSize.current });
    handle.current = attached;
    attached.show(box, {
      onState: setState,
      onPinch: (scale) => latest.current.onPinch(scale),
      onHold: (x, y) => latest.current.onHold(x, y),
      onPastTop: (x, y) => latest.current.onPastTop(x, y),
      onCopyKey: () => latest.current.onCopyKey(),
      onOffer: (text) => latest.current.onOffer(text),
    });
    setState(attached.state());
    return () => {
      handle.current = null;
      keptTerminals.put(sessionId, attached);
      setState(null);
    };
  }, [sessionId]);

  useEffect(() => {
    initialFontSize.current = fontSize;
    handle.current?.setFontSize(fontSize);
  }, [fontSize]);

  return { boxRef, state, handle };
}

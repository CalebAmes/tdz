// The optional sound: one short, soft tick made with WebAudio (no audio file). Browsers only let
// a page make sound after the person has touched it, so the audio context is created — and, if
// it starts suspended, woken — on the first key or tap after the sound was asked for.

let context: AudioContext | null = null;

function audio(): AudioContext | null {
  if (context) return context;
  if (typeof AudioContext === 'undefined') return null;
  try {
    context = new AudioContext();
  } catch {
    return null;
  }
  return context;
}

function wake(): void {
  void audio()?.resume().catch(() => undefined);
}

/**
 * Call when the person turns the sound on, and once on every page load while it is on: the next
 * gesture (this click, or the first tap later) unlocks the sound for the rest of the visit.
 */
export function armTick(): void {
  wake();
  const once = { once: true, capture: true } as const;
  window.addEventListener('pointerdown', wake, once);
  window.addEventListener('keydown', wake, once);
}

/** The tick once, right now, for the person who just turned it on (their click is the gesture that allows it). */
export async function sampleTick(): Promise<void> {
  try {
    await audio()?.resume();
  } catch {
    return; // no sound on this device: the switch still holds, there is just nothing to hear
  }
  playTick();
}

/** A soft tick: a sine a little above 800 Hz dropping a third, gone in a tenth of a second. Silent when sound is not allowed yet. */
export function playTick(): void {
  const ctx = audio();
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(840, t);
  osc.frequency.exponentialRampToValueAtTime(560, t + 0.09);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.12, t + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 0.12);
}

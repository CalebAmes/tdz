// OSC 52: a program hands the terminal a text for the clipboard. tmux does when something is copied
// in its copy mode, vim can be told to, and it works through ssh. The other half of the sequence,
// asking what is on the clipboard, is never answered. Pure, unit-tested; attach.ts decides whether
// an offer is taken.

/** Longer than this (as base64) is not put on the clipboard: about 1 MB of text. */
export const OFFER_MAX = 1_400_000;

/** The text offered by the data of an OSC 52 sequence ("c;aGVsbG8="); 'too long', or null when there is none to take. */
export function readOffer(data: string): { text: string } | 'too long' | null {
  const at = data.indexOf(';');
  if (at === -1) return null;
  const [target, payload] = [data.slice(0, at), data.slice(at + 1)];
  // "p" alone is X11's selection, which is not the clipboard
  if (target !== '' && !/[cs]/.test(target)) return null;
  if (payload === '?') return null;
  if (payload.length > OFFER_MAX) return 'too long';
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
  } catch {
    return null; // not base64
  }
  const text = new TextDecoder().decode(bytes);
  return text === '' ? null : { text }; // (nothing: some programs empty the clipboard like that)
}

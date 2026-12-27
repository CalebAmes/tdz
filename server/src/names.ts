// Names typed by people and shown in the UI and in logs.

// Characters that change how surrounding text is displayed without being visible themselves:
// control characters (C0, DEL, C1), bidirectional overrides/isolates/marks, zero-width characters.
// A name may not carry them — they can make one thing look like another.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;

/**
 * Orders file and folder names the way a person expects ("neon" next to "Neon", not after "Zed") —
 * with a fixed collation, so a listing is the same on every machine and under launchd, whatever
 * the server's locale is.
 */
export const compareNames: (a: string, b: string) => number = new Intl.Collator("en").compare;

/** The name without invisible characters and surrounding space. May be empty. */
export function cleanName(name: string): string {
  return name.replace(INVISIBLE, "").trim();
}

// Labels in sentence case, for zen mode and the quiet themes. (Plain TypeScript, so Node can run its tests directly.)

/** "NEEDS YOU 2m" -> "Needs you 2m". What is written small keeps its case, and so do the names of signals. */
export function plainWords(text: string): string {
  const small = text.replace(/\b[A-Z]{2,}\b/g, (word) => (/^SIG(?!NAL$)/.test(word) ? word : word.toLowerCase()));
  return small.charAt(0).toUpperCase() + small.slice(1);
}

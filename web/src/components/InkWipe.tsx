import { useState } from 'react';

/** A pass of the new state's color across a row or a card, once per change worth noticing (`count`, from useChangeCount). Gone once it has
 *  played: moving the row in the list would play it again. */
export function InkWipe({ count }: { count: number }) {
  const [played, setPlayed] = useState(0);
  return count > played ? <span key={count} className="inkwipe" aria-hidden="true" onAnimationEnd={() => setPlayed(count)} /> : null;
}

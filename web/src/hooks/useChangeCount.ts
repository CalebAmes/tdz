import { useRef } from 'react';

/**
 * Counts the changes of `value` that `worth` says matter; 0 until the first one. Use the count
 * as the key of an element whose CSS animation should play once per such change (and not when
 * the component first appears).
 */
export function useChangeCount<T>(value: T, worth: (prev: T, next: T) => boolean): number {
  const prev = useRef(value);
  const count = useRef(0);
  if (prev.current !== value) {
    if (worth(prev.current, value)) count.current += 1;
    prev.current = value;
  }
  return count.current;
}

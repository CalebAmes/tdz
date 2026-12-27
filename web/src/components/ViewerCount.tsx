import './ViewerCount.css';

/** "2 watching": how many browser terminals are attached to a session. Renders nothing for zero. */
export function ViewerCount({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="viewers mono" title={count === 1 ? '1 terminal attached' : count + ' terminals attached'}>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" aria-hidden="true">
        <path d="M1.5 8L5 4.5h6L14.5 8 11 11.5H5zM8 6.5v3" />
      </svg>
      {count}
      <span className="sr-only"> attached</span>
    </span>
  );
}

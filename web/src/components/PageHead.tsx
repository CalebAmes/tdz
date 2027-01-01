import { useQuiet } from '../hooks/useTheme.ts';
import { Misprint } from './Misprint.tsx';

export type PageHeadProps = {
  title: string;
  jp: string;
  /** catalogue number printed at the right, e.g. "TDZ-05" */
  no: string;
};

/** A page's title card: the word in the display face, a red katakana line, a catalogue number. In a quiet theme only the word. */
export function PageHead({ title, jp, no }: PageHeadProps) {
  const quiet = useQuiet();
  return (
    <header className="page-head">
      <h1>
        <Misprint text={title} />
      </h1>
      {!quiet && (
        <>
          <span className="page-head__jp jp">{jp}</span>
          <span className="page-head__no" aria-hidden="true">
            {no}
          </span>
        </>
      )}
    </header>
  );
}

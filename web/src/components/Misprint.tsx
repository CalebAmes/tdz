import './Misprint.css';

export type MisprintProps = {
  text: string;
  className?: string;
};

/**
 * Text printed in two plates, paper and red, with the red one set slightly off, as in cheap
 * print. With effects on it lands in register in a few steps when it appears, and slips again
 * under the pointer. The red copy is decoration: screen readers get the text once.
 */
export function Misprint({ text, className }: MisprintProps) {
  return (
    <span className={['misprint', className ?? ''].filter(Boolean).join(' ')} data-text={text}>
      {text}
    </span>
  );
}

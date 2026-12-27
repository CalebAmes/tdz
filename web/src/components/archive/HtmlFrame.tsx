import './HtmlFrame.css';

export type HtmlFrameProps = {
  /** The raw URL of the page (/kb/<source>/<path>). */
  src: string;
  title: string;
  /** Changes when the file does (its modification time): the frame then loads the page again. */
  version: number;
};

/**
 * An HTML document of a knowledge base, shown as the page it is — in a frame, never in the app's
 * own page. Such a page may have been written by an agent from whatever it found, so it runs
 * sandboxed: its scripts work, but it has no origin (no access to TDZ's API, storage or this
 * window) and cannot navigate the app away. The server sends the same sandbox as a header, which
 * also covers OPEN RAW in a tab of its own.
 */
export function HtmlFrame({ src, title, version }: HtmlFrameProps) {
  return (
    <div className="kbframe">
      <iframe key={version} className="kbframe__page" src={src} title={title} sandbox="allow-scripts allow-popups allow-forms" referrerPolicy="no-referrer" />
    </div>
  );
}

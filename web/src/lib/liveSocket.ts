// A WebSocket to the TDZ server that keeps itself connected.
// Used by the session list (/ws/events) and by every terminal (/ws/term/:id). Both protocols
// are "connect again and you get the full current state", so reconnecting needs no bookkeeping
// here: the caller just handles onOpen / onMessage again.

export type LiveSocketStatus =
  | 'connecting' // first attempt under way
  | 'open'
  | 'retrying' // lost or refused; another attempt is scheduled
  | 'closed'; // stopped for good (close() was called, or shouldRetry said no)

export type LiveSocketOptions = {
  /** Path on this origin, e.g. "/ws/events". The server only accepts same-origin sockets. */
  path: string;
  onStatus: (status: LiveSocketStatus) => void;
  /** Text frames arrive as strings, binary frames as ArrayBuffers. Never called for a socket that was replaced. */
  onMessage: (data: string | ArrayBuffer) => void;
  /** Asked when a socket closes; return false to give up (e.g. the session does not exist). Default: always retry. */
  shouldRetry?: (event: CloseEvent) => boolean;
};

export type LiveSocket = {
  /** Sends on the current socket if it is open; otherwise the data is dropped (and false returned). */
  send: (data: string | Uint8Array<ArrayBuffer>) => boolean;
  /** Drop the current connection, if any, and connect again right away. */
  reconnect: () => void;
  /**
   * From now until wake() a lost connection is not made again (for a terminal in the background).
   * The current one stays when `keep` is set, else it is dropped.
   */
  rest: (keep: boolean) => void;
  /** Ends the rest: connects if there is no connection. True when the one from before is still there. */
  wake: () => boolean;
  /** Stop for good and release everything. */
  close: () => void;
};

const BACKOFF_MIN_MS = 500;
const BACKOFF_MAX_MS = 5000;
/** Phones freeze background tabs and can leave a socket that looks open but is dead.
 *  After this long in the background on a touch device we reconnect instead of trusting it. */
const DISTRUST_AFTER_HIDDEN_MS = 30_000;

/** ws: for http pages, wss: for https ones (the phone uses the https address from "tailscale serve"). */
function socketUrl(path: string): string {
  return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + path;
}

export function openLiveSocket(options: LiveSocketOptions): LiveSocket {
  let ws: WebSocket | null = null;
  let stopped = false;
  let resting = false;
  let delay = BACKOFF_MIN_MS;
  let timer: number | undefined;
  let hiddenAt: number | null = null;

  function connect() {
    window.clearTimeout(timer);
    timer = undefined;
    if (stopped) return;
    const socket = new WebSocket(socketUrl(options.path));
    socket.binaryType = 'arraybuffer';
    ws = socket;

    socket.addEventListener('open', () => {
      if (ws === socket) options.onStatus('open');
    });
    socket.addEventListener('message', (event: MessageEvent<string | ArrayBuffer>) => {
      if (ws !== socket) return; // a late frame from a connection we already replaced
      delay = BACKOFF_MIN_MS; // the server is really talking to us again
      options.onMessage(event.data);
    });
    socket.addEventListener('close', (event) => {
      if (ws !== socket) return;
      ws = null;
      if (stopped) return;
      if (options.shouldRetry && !options.shouldRetry(event)) {
        stopped = true;
        removeListeners();
        options.onStatus('closed');
        return;
      }
      options.onStatus('retrying');
      if (resting) return;
      timer = window.setTimeout(connect, delay);
      delay = Math.min(delay * 2, BACKOFF_MAX_MS);
    });
    // An 'error' is always followed by 'close'; nothing to do for it separately.
  }

  /** Let go of a socket without waiting for its close handshake. */
  function drop() {
    const socket = ws;
    ws = null;
    if (socket) socket.close();
  }

  function reconnect() {
    if (stopped) return;
    drop();
    delay = BACKOFF_MIN_MS;
    options.onStatus('retrying');
    if (!resting) connect();
  }

  // Do not sit out a backoff when there is a good reason to think it will work now.
  function retryNowIfWaiting() {
    if (!stopped && !resting && !ws) {
      delay = BACKOFF_MIN_MS;
      connect();
    }
  }
  function onVisibility() {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    const hiddenFor = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    if (ws && hiddenFor > DISTRUST_AFTER_HIDDEN_MS && window.matchMedia('(pointer: coarse)').matches) reconnect();
    else retryNowIfWaiting();
  }
  function removeListeners() {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', retryNowIfWaiting);
  }
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', retryNowIfWaiting);

  options.onStatus('connecting');
  connect();

  return {
    send(data) {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(data);
      return true;
    },
    reconnect,
    rest(keep) {
      resting = true;
      window.clearTimeout(timer);
      if (!keep) drop();
    },
    wake() {
      resting = false;
      if (ws) return true;
      retryNowIfWaiting();
      return false;
    },
    close() {
      stopped = true;
      window.clearTimeout(timer);
      removeListeners();
      drop();
    },
  };
}

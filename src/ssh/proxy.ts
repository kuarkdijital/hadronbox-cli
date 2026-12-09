import type { SshTicket } from '../api/ssh';
import type { SocketFactory, SocketLike } from '../terminal/io';
import { sshSubprotocols } from './protocol';

/**
 * `hb ssh-proxy`: an OpenSSH `ProxyCommand`. ssh writes its raw bytes to our stdin and reads the server's bytes from
 * our stdout; we carry them unchanged in binary WebSocket messages to the edge (`wss://…/v1/ssh`, sub-protocols
 * `hb.ssh.v1` + `hb.tkt.<ticket>`), which bridges them to the machine's sshd.
 *
 * Rules:
 *   - stdout carries SSH bytes only; every message goes to stderr (one line, by the command).
 *   - stdin EOF closes the socket (a WebSocket has no half-close; ssh closes stdin only when it is done).
 *   - Once the server has sent a byte the connection cannot be resumed: a close ends the proxy and ssh (or the
 *     editor) reconnects, which fetches a new ticket. 4408 (the 3 h connection limit) ends it the same way.
 *   - Before the first server byte a transient close (edge restart, machine still starting, network) is retried with
 *     a new ticket within the readiness budget; the client bytes sent so far (ssh's banner and key exchange start)
 *     are replayed to the new connection.
 */

export interface ProxyStdio {
  /** Starts reading stdin; the returned function stops. */
  onData(listener: (chunk: Uint8Array) => void): () => void;
  /** stdin reached EOF. */
  onEnd(listener: () => void): () => void;
  pause(): void;
  resume(): void;
  /** Writes SSH bytes to stdout. */
  write(chunk: Uint8Array): void;
  /** SIGTERM / SIGHUP (ssh or the editor ends the proxy). */
  onSignal(listener: (signal: 'SIGTERM' | 'SIGHUP') => void): () => void;
}

export type ProxyOutcome =
  /** stdin EOF or a normal close: exit 0. */
  | { readonly kind: 'closed' }
  | { readonly kind: 'signal'; readonly signal: 'SIGTERM' | 'SIGHUP' }
  /** The socket closed (code 1006 when it never opened); `afterData`: the server had already sent bytes. */
  | { readonly kind: 'close'; readonly code: number; readonly afterData: boolean }
  /** A new ticket for a retry failed (CliError from the API, host key mismatch, …). */
  | { readonly kind: 'ticket-error'; readonly error: unknown }
  | { readonly kind: 'bad-url' };

export interface ProxyDeps {
  readonly stdio: ProxyStdio;
  readonly createSocket: SocketFactory;
  readonly apiUrl: string;
  /** A new ticket (host key checked) for a retry before the first server byte. */
  readonly issueTicket: () => Promise<SshTicket>;
  /** Retries stop once this time (ms since epoch, `now()`) has passed. */
  readonly retryDeadline: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly debug?: (line: string) => void;
}

/** Client bytes kept for a replay before the first server byte (banner + KEXINIT are a few KiB). */
export const REPLAY_MAX_BYTES = 256 * 1024;
/** stdin is paused while the socket has more than this queued, resumed below the low mark. */
export const SEND_HIGH_WATER = 1024 * 1024;
export const SEND_LOW_WATER = 256 * 1024;
const DRAIN_POLL_MS = 20;
/** Delay before a retry with a new ticket. */
export const PROXY_RETRY_DELAY_MS = 1000;
/** After stdin EOF the socket gets this long to close cleanly. */
const CLOSE_GRACE_MS = 1000;

/** Close codes worth one more ticket while the server has not answered yet. */
export function isRetryableBeforeData(code: number): boolean {
  if (code === 1001 || code === 1005 || code === 1006 || code === 1011 || code === 1012 || code === 1013) return true;
  if (code === 4409) return true;
  return code >= 4500 && code <= 4599;
}

/**
 * The ticket's `wsUrl` is only opened when it is `wss://…/v1/ssh` without credentials, query or fragment; `ws://`
 * only when the API itself is plain http (local development). Anything else → null.
 */
export function safeSshWsUrl(raw: string, apiUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  let insecureOk = false;
  try {
    insecureOk = new URL(apiUrl).protocol === 'http:';
  } catch {
    insecureOk = false;
  }
  if (url.protocol !== 'wss:' && !(insecureOk && url.protocol === 'ws:')) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/v1/ssh') return null;
  return url.toString();
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

function bufferedAmount(socket: SocketLike): number {
  const value = (socket as { bufferedAmount?: unknown }).bufferedAmount;
  return typeof value === 'number' ? value : 0;
}

export class SshProxyDriver {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private socket: SocketLike | null = null;
  private open = false;
  private serverSpoke = false;
  private stdinEnded = false;
  /** Client bytes not yet acknowledged by any server byte (replayed on a retry). */
  private early: Uint8Array[] = [];
  private earlyBytes = 0;
  private replayable = true;
  /** Client bytes read while no socket is open. */
  private pending: Uint8Array[] = [];
  private paused = false;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  private finished = false;
  private resolveRun: (outcome: ProxyOutcome) => void = () => undefined;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    private readonly deps: ProxyDeps,
    private ticket: SshTicket,
  ) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  run(): Promise<ProxyOutcome> {
    return new Promise<ProxyOutcome>((resolve) => {
      this.resolveRun = resolve;
      const { stdio } = this.deps;
      this.cleanups.push(stdio.onSignal((signal) => this.finish({ kind: 'signal', signal }, 1000)));
      this.cleanups.push(stdio.onEnd(() => this.onStdinEnd()));
      this.cleanups.push(stdio.onData((chunk) => this.onStdin(chunk)));
      this.connect();
    });
  }

  private debug(line: string): void {
    this.deps.debug?.(line);
  }

  private connect(): void {
    const url = safeSshWsUrl(this.ticket.wsUrl, this.deps.apiUrl);
    if (url === null) {
      this.finish({ kind: 'bad-url' });
      return;
    }
    let socket: SocketLike;
    try {
      socket = this.deps.createSocket(url, sshSubprotocols(this.ticket.ticket));
    } catch (error) {
      this.debug(`ssh socket failed: ${error instanceof Error ? error.message : String(error)}`);
      this.onClose(1006);
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.open = false;
    socket.onopen = () => {
      if (this.socket !== socket || this.finished) return;
      this.open = true;
      this.debug('ssh socket open');
      // `early` holds every client byte so far (a retry replays what the previous connection got before the server
      // answered); once it overflowed, `pending` holds what was read while no socket was open.
      const queued = this.replayable ? this.early : this.pending;
      this.pending = [];
      for (const chunk of queued) socket.send(chunk);
      this.checkBackpressure();
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket || this.finished) return;
      const bytes = toBytes(event.data);
      if (bytes === null || bytes.length === 0) return;
      if (!this.serverSpoke) {
        this.serverSpoke = true;
        this.early = [];
        this.earlyBytes = 0;
      }
      this.deps.stdio.write(bytes);
    };
    socket.onerror = () => undefined;
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.open = false;
      this.onClose(event.code);
    };
  }

  private onStdin(chunk: Uint8Array): void {
    if (this.finished || chunk.length === 0) return;
    // The stream may reuse its buffer: keep a copy of what can be replayed or queued.
    const copy = new Uint8Array(chunk);
    if (!this.serverSpoke && this.replayable) {
      this.earlyBytes += copy.length;
      if (this.earlyBytes > REPLAY_MAX_BYTES) {
        this.replayable = false;
        this.early = [];
      } else {
        this.early.push(copy);
      }
    }
    const socket = this.socket;
    if (socket !== null && this.open) {
      socket.send(copy);
      this.checkBackpressure();
    } else {
      this.pending.push(copy);
    }
  }

  private checkBackpressure(): void {
    const socket = this.socket;
    if (socket === null || this.paused || bufferedAmount(socket) <= SEND_HIGH_WATER) return;
    this.paused = true;
    this.deps.stdio.pause();
    const poll = () => {
      this.drainTimer = null;
      if (this.finished) return;
      const current = this.socket;
      if (current === null || bufferedAmount(current) <= SEND_LOW_WATER) {
        this.paused = false;
        this.deps.stdio.resume();
        return;
      }
      this.drainTimer = setTimeout(poll, DRAIN_POLL_MS);
    };
    this.drainTimer = setTimeout(poll, DRAIN_POLL_MS);
  }

  private onStdinEnd(): void {
    if (this.finished) return;
    this.stdinEnded = true;
    // Not open yet: nothing to flush; open: what ssh wrote is already queued on the socket.
    this.finish({ kind: 'closed' }, 1000);
  }

  private onClose(code: number): void {
    if (this.finished) return;
    this.debug(`ssh socket closed: ${code}`);
    if (this.stdinEnded || code === 1000) {
      this.finish({ kind: 'closed' });
      return;
    }
    const canRetry =
      !this.serverSpoke && this.replayable && isRetryableBeforeData(code) && this.now() < this.deps.retryDeadline;
    if (!canRetry) {
      this.finish({ kind: 'close', code, afterData: this.serverSpoke });
      return;
    }
    void this.retry();
  }

  private async retry(): Promise<void> {
    await this.sleep(PROXY_RETRY_DELAY_MS);
    if (this.finished) return;
    try {
      this.ticket = await this.deps.issueTicket();
    } catch (error) {
      this.finish({ kind: 'ticket-error', error });
      return;
    }
    if (this.finished) return;
    this.connect();
  }

  /** Ends the run once; `closeCode` closes a live socket first (a short grace lets the close frame go out). */
  private finish(outcome: ProxyOutcome, closeCode?: number): void {
    if (this.finished) return;
    this.finished = true;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    if (this.drainTimer !== null) clearTimeout(this.drainTimer);
    const socket = this.socket;
    this.socket = null;
    if (socket === null || closeCode === undefined) {
      this.resolveRun(outcome);
      return;
    }
    socket.onmessage = null;
    let done = false;
    const complete = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.resolveRun(outcome);
    };
    const timer = setTimeout(complete, CLOSE_GRACE_MS);
    socket.onclose = complete;
    try {
      socket.close(closeCode);
    } catch {
      complete();
    }
  }
}

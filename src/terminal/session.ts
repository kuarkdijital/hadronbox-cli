import type { TerminalTicket } from '../api/terminal';
import { CliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { SOCKET_OPEN, type SocketFactory, type SocketLike, type TerminalIO } from './io';
import {
  backoffDelay,
  clampDimension,
  closeAction,
  decodeAgentFrame,
  encodeAck,
  encodeDataFrames,
  encodeResize,
  encodeResume,
  FrameType,
  RECONNECT_BUDGET_MS,
  safeTerminalWsUrl,
  TERM_LIMITS,
  termSubprotocols,
  type EndReason,
  type ExitStatus,
  type LostReason,
  type TerminalSize,
} from './protocol';

export type SessionNotice = 'waking' | 'reconnecting' | 'truncated';
export type InterruptSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';

export type SessionOutcome =
  | { readonly kind: 'exit'; readonly exit: ExitStatus }
  | { readonly kind: 'ended'; readonly reason: EndReason }
  | { readonly kind: 'lost'; readonly reason: LostReason | 'bad-url'; readonly closeCode?: number }
  | { readonly kind: 'ticket-error'; readonly error: unknown }
  | { readonly kind: 'interrupted'; readonly signal: InterruptSignal };

export interface SessionDeps {
  readonly io: TerminalIO;
  readonly createSocket: SocketFactory;
  /** API base URL: `ws://` terminal URLs are accepted only when it is plain http (local development). */
  readonly apiUrl: string;
  /** POST /terminal-sessions/:id/tickets (reconnect). */
  issueTicket(sessionId: string, size: TerminalSize): Promise<TerminalTicket>;
  /** `status: "waking"`: poll the machine until it runs (bounded); false on timeout/abort. */
  waitUntilRunning(signal: AbortSignal): Promise<boolean>;
  notice(kind: SessionNotice): void;
  /** The first HELLO arrived: the remote shell / command runs. */
  onStarted(): void;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_SIZE: TerminalSize = { cols: 80, rows: 24 };
/** Keystrokes typed before the first HELLO are kept (≤ 64 KiB) and sent once the shell is attached. */
const PENDING_INPUT_MAX = TERM_LIMITS.clientDataFrameMaxBytes;
const CTRL_C = 0x03;

type ConnectResult = { kind: 'exit'; exit: ExitStatus } | { kind: 'close'; code: number };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

/**
 * One `hb sh` terminal over the edge WebSocket: raw local terminal, stdin → DATA, DATA → stdout, RESIZE on window
 * changes, ACK every 64 KiB, and reconnect with RESUME after a drop (0.5 → 8 s back-off, 120 s budget). Resolves
 * with how the session ended; never throws. The caller ends the session on the API afterwards.
 */
export class TerminalSessionDriver {
  private size: TerminalSize;
  private sessionId: string;
  private resumeToken: string | null = null;
  private offset = 0;
  private lastAck = 0;
  private connected = false;
  private started = false;
  private finished = false;
  private socket: SocketLike | null = null;
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private attempt = 0;
  private reconnectStartedAt: number | null = null;
  private unauthorizedRetried = false;
  /** Next reconnect without back-off (1001, first 4401). */
  private immediate = false;
  private readonly first: TerminalTicket;
  private wake: AbortController | null = null;
  private interrupt: ((outcome: SessionOutcome) => void) | null = null;

  constructor(
    private readonly deps: SessionDeps,
    first: TerminalTicket,
  ) {
    this.sessionId = first.sessionId;
    this.first = first;
    this.size = this.currentSize();
  }

  async run(): Promise<SessionOutcome> {
    const { io } = this.deps;
    const interrupted = new Promise<SessionOutcome>((resolve) => {
      this.interrupt = resolve;
    });
    io.setRawMode(true);
    const stopInput = io.onInput((chunk) => this.input(chunk));
    const stopResize = io.onResize(() => this.resize());
    const stopSignals = io.onSignal((signal) => this.stop(signal));
    try {
      return await Promise.race([this.loop(), interrupted]);
    } finally {
      this.finished = true;
      this.wake?.abort();
      this.closeSocket(1000);
      stopSignals();
      stopResize();
      stopInput();
      io.setRawMode(false);
    }
  }

  private currentSize(): TerminalSize {
    const size = this.deps.io.size();
    if (size === null) return DEFAULT_SIZE;
    return { cols: clampDimension(size.cols, DEFAULT_SIZE.cols), rows: clampDimension(size.rows, DEFAULT_SIZE.rows) };
  }

  private stop(signal: InterruptSignal): void {
    this.interrupt?.({ kind: 'interrupted', signal });
  }

  private input(chunk: Uint8Array): void {
    if (this.finished) return;
    if (this.connected) {
      for (const frame of encodeDataFrames(chunk)) this.send(frame);
      return;
    }
    // Not attached (connecting / reconnecting): Ctrl+C leaves, other keys wait for the shell.
    if (chunk.includes(CTRL_C)) {
      this.stop('SIGINT');
      return;
    }
    if (this.pendingBytes + chunk.length <= PENDING_INPUT_MAX) {
      this.pending.push(chunk.slice());
      this.pendingBytes += chunk.length;
    }
  }

  private resize(): void {
    const next = this.currentSize();
    const changed = next.cols !== this.size.cols || next.rows !== this.size.rows;
    this.size = next;
    if (changed && this.connected) this.send(encodeResize(this.size));
  }

  private send(frame: Uint8Array): void {
    if (this.socket !== null && this.socket.readyState === SOCKET_OPEN) this.socket.send(frame);
  }

  private closeSocket(code: number): void {
    const socket = this.socket;
    this.socket = null;
    this.connected = false;
    if (socket === null) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close(code);
    } catch {
      // Already closing.
    }
  }

  private async loop(): Promise<SessionOutcome> {
    let ticket: TerminalTicket | null = this.first;
    for (;;) {
      if (this.finished) return { kind: 'interrupted', signal: 'SIGINT' };
      if (ticket !== null) {
        const outcome = await this.connectWith(ticket);
        if (outcome !== null) return outcome;
      }
      // Reconnect: back-off, then a new ticket for the same session.
      const now = (this.deps.now ?? Date.now)();
      this.reconnectStartedAt ??= now;
      if (now - this.reconnectStartedAt >= RECONNECT_BUDGET_MS) return { kind: 'lost', reason: 'gave-up' };
      const delay = this.immediate ? 0 : backoffDelay(this.attempt, (this.deps.random ?? Math.random)());
      this.immediate = false;
      this.attempt += 1;
      this.deps.notice('reconnecting');
      await (this.deps.sleep ?? defaultSleep)(delay);
      if (this.finished) return { kind: 'interrupted', signal: 'SIGINT' };
      try {
        ticket = await this.deps.issueTicket(this.sessionId, this.size);
      } catch (error) {
        if (error instanceof CliError && error.code === 'TERMINAL_SESSION_NOT_FOUND') {
          return { kind: 'ended', reason: 'not-found' };
        }
        if (error instanceof CliError && error.exitCode === ExitCode.NETWORK) {
          ticket = null;
          continue;
        }
        return { kind: 'ticket-error', error };
      }
    }
  }

  /** Connects with one ticket. Returns the final outcome, or null when the loop should reconnect. */
  private async connectWith(ticket: TerminalTicket): Promise<SessionOutcome | null> {
    if (ticket.status === 'waking') {
      if (!this.started) this.deps.notice('waking');
      this.wake = new AbortController();
      // Not running after the wait: connect anyway; the edge answers 4409 and the next ticket wakes it again.
      await this.deps.waitUntilRunning(this.wake.signal).catch(() => false);
      this.wake = null;
      if (this.finished) return { kind: 'interrupted', signal: 'SIGINT' };
    }
    const url = safeTerminalWsUrl(ticket.wsUrl, this.deps.apiUrl);
    if (url === null) return { kind: 'lost', reason: 'bad-url' };
    // A ticket that asks for RESUME without a resume token from an earlier HELLO cannot be used.
    if (ticket.resume && this.resumeToken === null) return { kind: 'lost', reason: 'protocol' };

    const result = await this.connect(url, ticket);
    if (result.kind === 'exit') return { kind: 'exit', exit: result.exit };
    if (this.finished) return { kind: 'interrupted', signal: 'SIGINT' };
    const action = closeAction(result.code, this.unauthorizedRetried);
    if (result.code === 4401) this.unauthorizedRetried = true;
    switch (action.kind) {
      case 'end':
        return { kind: 'ended', reason: action.reason };
      case 'lost':
        return { kind: 'lost', reason: action.reason, closeCode: result.code };
      default:
        this.immediate = action.immediate;
        return null;
    }
  }

  private connect(url: string, ticket: TerminalTicket): Promise<ConnectResult> {
    return new Promise<ConnectResult>((resolve) => {
      let settled = false;
      const finish = (result: ConnectResult) => {
        if (settled) return;
        settled = true;
        if (this.socket === socket) this.closeSocket(1000);
        resolve(result);
      };
      let socket: SocketLike;
      try {
        socket = this.deps.createSocket(url, termSubprotocols(ticket.ticket));
      } catch {
        resolve({ kind: 'close', code: 1006 });
        return;
      }
      socket.binaryType = 'arraybuffer';
      this.socket = socket;
      socket.onopen = () => {
        if (ticket.resume && this.resumeToken !== null) {
          this.send(
            encodeResume({ sessionId: this.sessionId, resumeToken: this.resumeToken, lastOffset: this.offset }),
          );
        }
      };
      socket.onmessage = (ev) => {
        const bytes = toBytes(ev.data);
        // Every message is binary; text messages are a protocol error on the sender's side and are ignored.
        if (bytes === null) return;
        const exit = this.handleFrame(bytes);
        if (exit !== null) finish({ kind: 'exit', exit });
      };
      socket.onclose = (ev) => finish({ kind: 'close', code: ev.code });
      socket.onerror = () => {
        // Always followed by close (1006 when the upgrade or the network failed).
      };
    });
  }

  /** Handles one edge frame; returns the exit status on EXIT. */
  private handleFrame(message: Uint8Array): ExitStatus | null {
    const decoded = decodeAgentFrame(message);
    if (!decoded.ok) return null;
    const frame = decoded.frame;
    switch (frame.type) {
      case FrameType.Hello: {
        this.sessionId = frame.hello.sessionId;
        this.resumeToken = frame.hello.resumeToken;
        this.offset = frame.hello.outOffset;
        this.lastAck = this.offset;
        this.connected = true;
        this.attempt = 0;
        this.reconnectStartedAt = null;
        this.unauthorizedRetried = false;
        if (frame.hello.truncated) this.deps.notice('truncated');
        if (!this.started) {
          this.started = true;
          this.deps.onStarted();
        }
        // The window may have changed meanwhile (the PTY was registered with the size at open).
        this.size = this.currentSize();
        this.send(encodeResize(this.size));
        const pending = this.pending;
        this.pending = [];
        this.pendingBytes = 0;
        for (const chunk of pending) for (const f of encodeDataFrames(chunk)) this.send(f);
        return null;
      }
      case FrameType.Data: {
        if (!this.connected) return null;
        this.offset += frame.data.length;
        this.deps.io.write(frame.data);
        if (this.offset - this.lastAck >= TERM_LIMITS.ackEveryBytes) {
          this.lastAck = this.offset;
          this.send(encodeAck(this.offset));
        }
        return null;
      }
      case FrameType.Exit:
        this.resumeToken = null;
        return frame.exit;
      default:
        return null;
    }
  }
}

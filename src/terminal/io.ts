import type { TerminalSize } from './protocol';

/** The subset of a WHATWG WebSocket the terminal driver uses (Node ≥ 22 global, or a fake in tests). */
export interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type SocketFactory = (url: string, protocols: string[]) => SocketLike;

export const SOCKET_OPEN = 1;

/**
 * The local terminal as `hb sh` sees it. bin.ts wires it to process.stdin / stdout / signals; tests pass a fake.
 */
export interface TerminalIO {
  readonly stdinIsTTY: boolean;
  /** Current window size, or null when stdout is not a terminal. */
  size(): TerminalSize | null;
  setRawMode(on: boolean): void;
  /** Starts reading stdin; the returned function stops (and lets the process exit). */
  onInput(listener: (chunk: Uint8Array) => void): () => void;
  /** Window size changes (SIGWINCH). */
  onResize(listener: () => void): () => void;
  /** SIGTERM / SIGHUP while the session runs (handled: the session is ended before exiting). */
  onSignal(listener: (signal: 'SIGTERM' | 'SIGHUP') => void): () => void;
  write(chunk: Uint8Array): void;
}

interface ReadStream {
  readonly isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
  on(event: 'data', listener: (chunk: Uint8Array | string) => void): unknown;
  off(event: 'data', listener: (chunk: Uint8Array | string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

interface WriteStream {
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
  write(chunk: Uint8Array): boolean;
  on(event: 'resize', listener: () => void): unknown;
  off(event: 'resize', listener: () => void): unknown;
}

interface SignalSource {
  on(event: 'SIGTERM' | 'SIGHUP', listener: () => void): unknown;
  off(event: 'SIGTERM' | 'SIGHUP', listener: () => void): unknown;
}

/** TerminalIO on Node's process streams. */
export function processTerminal(stdin: ReadStream, stdout: WriteStream, signals: SignalSource): TerminalIO {
  return {
    stdinIsTTY: stdin.isTTY === true,
    size() {
      if (stdout.isTTY !== true || !stdout.columns || !stdout.rows) return null;
      return { cols: stdout.columns, rows: stdout.rows };
    },
    setRawMode(on) {
      if (stdin.isTTY === true && typeof stdin.setRawMode === 'function') stdin.setRawMode(on);
    },
    onInput(listener) {
      const handler = (chunk: Uint8Array | string) =>
        listener(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
      stdin.on('data', handler);
      stdin.resume();
      return () => {
        stdin.off('data', handler);
        stdin.pause();
      };
    },
    onResize(listener) {
      stdout.on('resize', listener);
      return () => stdout.off('resize', listener);
    },
    onSignal(listener) {
      const term = () => listener('SIGTERM');
      const hup = () => listener('SIGHUP');
      signals.on('SIGTERM', term);
      signals.on('SIGHUP', hup);
      return () => {
        signals.off('SIGTERM', term);
        signals.off('SIGHUP', hup);
      };
    },
    write(chunk) {
      stdout.write(chunk);
    },
  };
}

/** Node ≥ 22 has a global WebSocket (Node 20 only behind --experimental-websocket); null when it is missing. */
export function globalSocketFactory(): SocketFactory | null {
  const Ctor = (globalThis as { WebSocket?: new (url: string, protocols: string[]) => SocketLike }).WebSocket;
  if (typeof Ctor !== 'function') return null;
  return (url, protocols) => new Ctor(url, protocols);
}

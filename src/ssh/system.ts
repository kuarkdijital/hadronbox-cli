import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import type { ProxyStdio } from './proxy';
import type { SelfCommand } from './config-file';

/**
 * What the SSH commands need from the operating system, injected so tests can run without a real ssh, stdin or
 * WebSocket. bin.ts wires the real process; {@link defaultSshSystem} is the fallback for main().
 */
export interface SshSystem {
  /** `hb ssh-proxy`: raw stdin/stdout. */
  readonly stdio: ProxyStdio | null;
  /** Runs a program with the terminal attached (`hb ssh` → system ssh). Rejects with code ENOENT when it is missing. */
  spawnInteractive(file: string, args: readonly string[]): Promise<{ code: number | null; signal: string | null }>;
  /** How to start this CLI from an ssh ProxyCommand; null when it cannot be determined. */
  readonly self: SelfCommand | null;
  /** Computer name, used in the default name of a registered key. */
  readonly hostname: string;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

interface ReadStream {
  on(event: 'data', listener: (chunk: Uint8Array | string) => void): unknown;
  off(event: 'data', listener: (chunk: Uint8Array | string) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  off(event: 'end', listener: () => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

interface WriteStream {
  write(chunk: Uint8Array): boolean;
}

interface SignalSource {
  on(event: 'SIGTERM' | 'SIGHUP', listener: () => void): unknown;
  off(event: 'SIGTERM' | 'SIGHUP', listener: () => void): unknown;
}

/** ProxyStdio on Node's process streams. */
export function processProxyStdio(stdin: ReadStream, stdout: WriteStream, signals: SignalSource): ProxyStdio {
  return {
    onData(listener) {
      const handler = (chunk: Uint8Array | string) =>
        listener(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
      stdin.on('data', handler);
      stdin.resume();
      return () => {
        stdin.off('data', handler);
        stdin.pause();
      };
    },
    onEnd(listener) {
      stdin.on('end', listener);
      return () => stdin.off('end', listener);
    },
    pause() {
      stdin.pause();
    },
    resume() {
      stdin.resume();
    },
    write(chunk) {
      stdout.write(chunk);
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
  };
}

export function spawnInteractive(
  file: string,
  args: readonly string[],
): Promise<{ code: number | null; signal: string | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args], { stdio: 'inherit', shell: false, windowsHide: false });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

/** node + the CLI script of this process, symlinks resolved (npm's bin links point into node_modules). */
export function selfCommand(execPath: string, script: string | undefined): SelfCommand | null {
  if (script === undefined || script === '') return null;
  try {
    return { node: realpathSync(execPath), script: realpathSync(script) };
  } catch {
    return null;
  }
}

export const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Defaults when the runner passes no SshSystem: no stdio (proxy refuses), real spawn, no self path. */
export function defaultSshSystem(hostname: string): SshSystem {
  return { stdio: null, spawnInteractive, self: null, hostname, now: Date.now, sleep: realSleep };
}

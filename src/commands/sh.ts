import { parseMachine } from '../api/machines';
import { resolveMachine } from '../api/resolve-machine';
import {
  endTerminalSession,
  issueTerminalTicket,
  openTerminalSession,
  terminalTerm,
  type TerminalTicket,
} from '../api/terminal';
import { CliError, cliError, toCliError } from '../errors/cli-error';
import { remoteExitCode } from '../errors/exit-codes';
import type { Localized } from '../i18n';
import { apiPath, type ApiClient } from '../http/client';
import { clampDimension, WAKE_POLL_MS, WAKE_WAIT_MS, type TerminalSize } from '../terminal/protocol';
import { TerminalSessionDriver, type SessionNotice, type SessionOutcome } from '../terminal/session';
import { buildCommand } from './exec';
import type { CommandContext, CommandSpec } from './types';

const NOTICES: Readonly<Record<SessionNotice, Localized>> = {
  waking: { tr: 'Makine devam ettiriliyor…', en: 'Resuming the machine…' },
  reconnecting: { tr: '[hb] Bağlantı koptu, yeniden bağlanılıyor…', en: '[hb] Connection lost, reconnecting…' },
  truncated: {
    tr: '[hb] Bağlantı koptuğu sırada üretilen çıktının bir kısmı gösterilemiyor.',
    en: '[hb] Part of the output produced while disconnected cannot be shown.',
  },
};

/** Appended to the open-terminal limit error (402 PLAN_LIMIT_TERMINALS). */
export const TERMINAL_LIMIT_HINT: Localized = {
  tr: 'Açık bir terminal oturumunu (panel sekmesi ya da başka bir hb sh) kapatıp tekrar dene; kopan oturumlar en geç 11 dakikada kendiliğinden kapanır.',
  en: 'Close an open terminal session (a panel tab or another hb sh) and try again; dropped sessions close on their own within 11 minutes.',
};

function withTerminalLimitHint(error: unknown): unknown {
  if (!(error instanceof CliError) || error.code !== 'PLAN_LIMIT_TERMINALS') return error;
  const hint = (lang: 'tr' | 'en') =>
    error.localized[lang].includes(TERMINAL_LIMIT_HINT[lang])
      ? error.localized[lang]
      : `${error.localized[lang]} ${TERMINAL_LIMIT_HINT[lang]}`;
  return new CliError({
    code: error.code,
    exitCode: error.exitCode,
    message: { tr: hint('tr'), en: hint('en') },
    details: error.details,
    httpStatus: error.httpStatus,
    cause: error.cause,
  });
}

function terminalSize(ctx: CommandContext): TerminalSize {
  const size = ctx.terminal?.size() ?? null;
  return { cols: clampDimension(size?.cols, 80), rows: clampDimension(size?.rows, 24) };
}

/** Polls GET /sandboxes/:id every second (≤ 20 s) until the machine runs; read errors count as "not yet". */
export async function waitUntilRunning(
  api: ApiClient,
  sandboxId: string,
  signal: AbortSignal,
  waitMs: number = WAKE_WAIT_MS,
): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (!signal.aborted && Date.now() < deadline) {
    try {
      const machine = await api.get(apiPath`/sandboxes/${sandboxId}`, parseMachine, { signal });
      if (machine.status === 'running') return true;
      if (machine.status !== 'paused') return false;
    } catch {
      if (signal.aborted) return false;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, WAKE_POLL_MS);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
  return false;
}

/** How the session ended → the CLI's exit code, or a CliError (exit 125 via passthrough once the CLI reports it). */
export function outcomeResult(outcome: SessionOutcome): number | CliError {
  switch (outcome.kind) {
    case 'exit':
      return remoteExitCode(outcome.exit.code, outcome.exit.signal);
    case 'interrupted':
      return cliError('INTERRUPTED', undefined, { details: { signal: outcome.signal } });
    case 'ended':
      return cliError(outcome.reason === 'max-duration' ? 'TERMINAL_MAX_DURATION' : 'TERMINAL_SESSION_ENDED');
    case 'ticket-error':
      return toCliError(outcome.error);
    case 'lost':
      switch (outcome.reason) {
        case 'bad-url':
          return cliError('TERMINAL_BAD_WS_URL');
        case 'gave-up':
          return cliError('TERMINAL_CONNECTION_LOST');
        case 'taken-over':
          return cliError('TERMINAL_TAKEN_OVER');
        case 'limit':
          return cliError('TERMINAL_CONNECTION_LIMIT');
        case 'unauthorized':
          return cliError('TERMINAL_UNAUTHORIZED');
        default:
          return cliError(
            'TERMINAL_CLOSED',
            { code: outcome.closeCode ?? '-' },
            { details: { closeCode: outcome.closeCode ?? null } },
          );
      }
    default:
      return cliError('INTERNAL');
  }
}

export const shCommand: CommandSpec = {
  name: 'sh',
  summary: {
    tr: 'Makinede etkileşimli terminal açar (kabuk ya da verilen komut)',
    en: 'Open an interactive terminal in a machine (a shell or the given command)',
  },
  usage: 'sh <ad> [-- <komut> [argüman...]]',
  examples: ['hb sh web', 'hb sh web -- htop', 'hb sh web -- "npm run dev"'],
  notes: {
    tr: 'Terminal (TTY) ister ve Node.js 22 veya üstü gerektirir. Ctrl+C dahil tüm tuşlar makineye gider; kabuktan exit ile çıkarsın. Pencere boyutu izlenir; bağlantı koparsa iki dakikaya kadar yeniden bağlanır. Çıkış kodu uzak kabuğun ya da komutunkidir; CLI tarafındaki hatalar 125 ile biter. Çıkınca oturum kapatılır. Anahtar kapsamı: machines:exec.',
    en: 'Needs a terminal (TTY) and Node.js 22 or newer. Every key, Ctrl+C included, goes to the machine; leave the shell with exit. The window size is followed; a dropped connection is retried for up to two minutes. The exit code is the remote shell’s or command’s; CLI-side failures exit 125. The session is closed on exit. Key scope: machines:exec.',
  },
  maxPositionals: 1,
  passthroughExit: true,
  async run(ctx) {
    const ref = ctx.args.positionals[0];
    if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<ad>' : '<name>' });
    if (ctx.out.json) throw cliError('CONFLICTING_OPTIONS', { first: 'sh', second: '--json' });
    if (ctx.args.rest.length > 0 && ctx.args.rest.every((part) => part.trim() === '')) {
      throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '-- <komut>' : '-- <command>' });
    }
    const command = ctx.args.rest.length > 0 ? buildCommand(ctx.args.rest) : undefined;
    const terminal = ctx.terminal;
    if (terminal === undefined || !terminal.stdinIsTTY) throw cliError('SH_REQUIRES_TTY');
    const createSocket = ctx.createSocket;
    if (createSocket === null) throw cliError('SH_WEBSOCKET_UNAVAILABLE', { current: ctx.nodeVersion });

    const api = await ctx.services.api();
    const { apiUrl } = await ctx.services.config();
    const machine = await resolveMachine(api, ref);
    let ticket: TerminalTicket;
    try {
      ticket = await openTerminalSession(api, machine.id, {
        size: terminalSize(ctx),
        term: terminalTerm(ctx.env.TERM),
        ...(command === undefined ? {} : { command }),
      });
    } catch (error) {
      throw withTerminalLimitHint(error);
    }

    let started = false;
    const notice = (kind: SessionNotice) => {
      const text = NOTICES[kind][ctx.lang];
      // Raw mode: a bare \n would not return the cursor.
      ctx.out.raw('stderr', kind === 'waking' ? `${text}\r\n` : `\r\n${text}\r\n`);
    };
    const driver = new TerminalSessionDriver(
      {
        io: terminal,
        createSocket,
        apiUrl,
        issueTicket: (sessionId, size) => issueTerminalTicket(api, sessionId, size),
        waitUntilRunning: (signal) => waitUntilRunning(api, machine.id, signal),
        notice,
        onStarted: () => {
          started = true;
          ctx.markRemoteStarted();
        },
      },
      ticket,
    );
    let outcome: SessionOutcome;
    try {
      outcome = await driver.run();
    } finally {
      // Free the open-terminal slot at once (otherwise a detached session counts for ~11 minutes). 204 / 404 both
      // mean it is over; any failure here must not hide the session's own result.
      await endTerminalSession(api, ticket.sessionId).catch((error: unknown) => {
        ctx.out.debug(`terminal session end failed: ${toCliError(error).code}`);
      });
    }
    const result = outcomeResult(outcome);
    if (typeof result === 'number') return result;
    // The remote side may have left the cursor mid-line.
    if (started) ctx.out.raw('stderr', '\n');
    throw result;
  },
};

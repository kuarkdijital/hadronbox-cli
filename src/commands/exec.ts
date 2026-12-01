import { stringValue } from '../args/parse';
import {
  parseExecCancelled,
  parseExecStarted,
  readEvents,
  SSE_DATA_ENCODING_HEADER,
  streamEncoding,
} from '../api/exec';
import { resolveMachine } from '../api/resolve-machine';
import { CliError, cliError, toCliError } from '../errors/cli-error';
import { remoteExitCode } from '../errors/exit-codes';
import { apiPath, type ApiClient } from '../http/client';
import type { Localized } from '../i18n';
import type { CommandContext, CommandSpec } from './types';

/** Largest `--timeout` in seconds (the API caps a command at 1 hour). */
const MAX_TIMEOUT_SECONDS = 3600;
/** Extra seconds the CLI waits beyond `--timeout` so the machine can report the kill before the CLI gives up. */
const TIMEOUT_GRACE_SECONDS = 10;
/** With --json the output is collected into one document; each stream keeps at most this many characters. */
const JSON_CAPTURE_LIMIT = 10 * 1024 * 1024;

const SAFE_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** POSIX single-quote quoting for one argument. */
function shellQuote(arg: string): string {
  return SAFE_ARG.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * One argument after `--` is a shell command line as typed (`hb exec web -- "ls | wc -l"`); several arguments are an
 * argv, quoted so `hb exec web -- sh -c 'echo hi'` reaches the machine as written.
 */
export function buildCommand(rest: readonly string[]): string {
  const [only] = rest;
  return rest.length === 1 && only !== undefined ? only : rest.map(shellQuote).join(' ');
}

function timeoutSeconds(ctx: CommandContext): number | undefined {
  const raw = stringValue(ctx.args.values, 'timeout');
  if (raw === undefined) return undefined;
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_TIMEOUT_SECONDS) {
    throw cliError('INVALID_OPTION_VALUE', { option: '--timeout', value: raw, allowed: `1–${MAX_TIMEOUT_SECONDS}` });
  }
  return Number(raw);
}

/** Longest wait for the cancel call on Ctrl+C (the CLI's own cleanup budget is a bit longer). */
const CANCEL_TIMEOUT_MS = 2500;

const CANCELLED: Localized = { tr: 'Makinedeki komut durduruldu.', en: 'The command in the machine was stopped.' };

/**
 * Ctrl+C: asks the API to stop the remote command (its process group is killed in the machine). Best effort: an API
 * without the cancel route (404) or a network error leaves the command running, as before.
 */
async function cancelRemote(ctx: CommandContext, api: ApiClient, sandboxId: string, executionId: string): Promise<void> {
  try {
    const result = await api.post(
      apiPath`/sandboxes/${sandboxId}/executions/${executionId}/cancel`,
      parseExecCancelled,
      { timeoutMs: CANCEL_TIMEOUT_MS },
    );
    if (result.cancelled) ctx.out.info(CANCELLED[ctx.lang]);
  } catch (error) {
    ctx.out.debug(`exec cancel failed: ${toCliError(error).code}`);
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export const execCommand: CommandSpec = {
  name: 'exec',
  summary: {
    tr: 'Makinede komut çalıştırır; çıktıyı akıtır, çıkış koduyla biter',
    en: 'Run a command in a machine; streams the output and exits with its exit code',
  },
  usage: 'exec <ad> [--timeout <sn>] -- <komut> [argüman...]',
  examples: [
    'hb exec web -- ls -la',
    'hb exec web --timeout 60 -- "npm test | tail -20"',
    'hb exec web --json -- uname -a',
  ],
  notes: {
    tr: 'Tek argüman kabuk satırı sayılır; birden çok argüman olduğu gibi (tırnaklanarak) iletilir. Çıkış kodu uzak komutunkidir; CLI tarafındaki hatalar 125 ile biter (ayrıntı: --json, details.cliExitCode). Ctrl+C makinedeki komutu da durdurur (0.3.0 ile; 130). stdin iletilmez.',
    en: 'A single argument is a shell line; several arguments are passed as written (quoted). The exit code is the remote command’s; CLI-side failures exit 125 (see --json, details.cliExitCode). Ctrl+C also stops the command in the machine (from 0.3.0; 130). stdin is not forwarded.',
  },
  options: {
    timeout: {
      type: 'string',
      valueName: 'sn',
      description: {
        tr: `Komut bu kadar saniyede bitmezse sonlandırılır (1–${MAX_TIMEOUT_SECONDS})`,
        en: `Stop the command if it runs longer than this many seconds (1–${MAX_TIMEOUT_SECONDS})`,
      },
    },
  },
  maxPositionals: 1,
  passthroughExit: true,
  async run(ctx) {
    const ref = ctx.args.positionals[0];
    if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<ad>' : '<name>' });
    if (ctx.args.rest.length === 0 || ctx.args.rest.every((part) => part.trim() === '')) {
      throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '-- <komut>' : '-- <command>' });
    }
    const seconds = timeoutSeconds(ctx);

    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const started = await api.post(apiPath`/sandboxes/${machine.id}/exec`, parseExecStarted, {
      body: {
        command: buildCommand(ctx.args.rest),
        ...(seconds === undefined ? {} : { timeoutMs: seconds * 1000 }),
      },
    });
    ctx.markRemoteStarted();
    const removeInterrupt = ctx.onInterrupt(() => cancelRemote(ctx, api, machine.id, started.executionId));

    const controller = new AbortController();
    let timedOut = false;
    const timer =
      seconds === undefined
        ? undefined
        : setTimeout(
            () => {
              timedOut = true;
              controller.abort();
            },
            (seconds + TIMEOUT_GRACE_SECONDS) * 1000,
          );

    const captured = { stdout: '', stderr: '' };
    let exitCode: number | undefined;
    try {
      // Exact output (a literal "\n" stays text); an older API ignores the header and the CLI reads its old form.
      const response = await api.openStream(
        apiPath`/sandboxes/${machine.id}/executions/${started.executionId}/output`,
        { signal: controller.signal, headers: { [SSE_DATA_ENCODING_HEADER]: 'json' } },
      );
      for await (const event of readEvents(response.body, streamEncoding(response))) {
        if (event.type === 'stdout' || event.type === 'stderr') {
          if (ctx.out.json) {
            if (captured[event.type].length < JSON_CAPTURE_LIMIT) captured[event.type] += event.data;
          } else {
            ctx.out.raw(event.type, event.data);
          }
        } else if (event.type === 'exit') {
          const parsed = Number(event.data);
          exitCode = remoteExitCode(event.data.trim() !== '' && Number.isInteger(parsed) ? parsed : null, null);
          break;
        } else if (event.type === 'error') {
          throw cliError('EXEC_STREAM_LOST');
        }
      }
    } catch (error) {
      if (error instanceof CliError) throw error;
      if (timedOut) throw cliError('TIMEOUT', { seconds: seconds ?? 0 }, { cause: error });
      if (isAbort(error)) throw cliError('INTERRUPTED', undefined, { cause: error });
      throw cliError('EXEC_STREAM_LOST', undefined, { cause: error });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      removeInterrupt();
    }
    if (exitCode === undefined) throw cliError('EXEC_STREAM_LOST');

    if (ctx.out.json) {
      ctx.out.jsonValue({
        executionId: started.executionId,
        exitCode,
        stdout: captured.stdout,
        stderr: captured.stderr,
      });
    }
    return exitCode;
  },
};

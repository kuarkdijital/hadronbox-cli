import { parseMachine, SANDBOX_ID_PATTERN, type Machine } from '../api/machines';
import { resolveMachine } from '../api/resolve-machine';
import { openSshSession, type SshTicket } from '../api/ssh';
import { readPrivateFile } from '../config/secure-file';
import { CliError, cliError, toCliError } from '../errors/cli-error';
import { remoteExitCode } from '../errors/exit-codes';
import { apiPath, type ApiClient } from '../http/client';
import { redactSecrets } from '../redact';
import { hostAlias, pinnedFingerprint, sshPaths } from '../ssh/config-file';
import { SshProxyDriver, type ProxyOutcome } from '../ssh/proxy';
import { refreshSshSetup } from './ssh-config';
import { waitUntilRunning } from './sh';
import type { CommandContext, CommandSpec } from './types';

/** `hb ssh-proxy` keeps asking for a ticket while the machine is getting ready (503 SSH_NOT_READY) this long. */
export const SSH_READY_BUDGET_MS = 60_000;
/** A machine resumed by `hb ssh` gets this long to run. */
const RESUME_WAIT_MS = 60_000;
const RETRY_AFTER_MIN_S = 1;
const RETRY_AFTER_MAX_S = 10;

function retryAfterMs(error: CliError): number {
  const raw = error.details?.retryAfterSeconds;
  const seconds = typeof raw === 'number' && Number.isFinite(raw) ? raw : 5;
  return Math.min(RETRY_AFTER_MAX_S, Math.max(RETRY_AFTER_MIN_S, seconds)) * 1000;
}

/**
 * One ticket: 503 SSH_NOT_READY is retried (Retry-After, 1–10 s) until `deadline`; the host key in the answer must
 * match the pinned one before anything is sent; a machine the API is waking gets up to 20 s to run.
 */
export async function issueSshTicket(input: {
  api: ApiClient;
  sandboxId: string;
  machine: string;
  pinned: string;
  deadline: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}): Promise<SshTicket> {
  let ticket: SshTicket;
  for (;;) {
    try {
      ticket = await openSshSession(input.api, input.sandboxId, 'auto');
      break;
    } catch (error) {
      if (!(error instanceof CliError) || error.code !== 'SSH_NOT_READY') throw error;
      const remaining = input.deadline - input.now();
      if (remaining <= 0) throw error;
      await input.sleep(Math.min(retryAfterMs(error), remaining));
    }
  }
  if (ticket.hostKey.fingerprintSha256 !== input.pinned) {
    throw cliError(
      'SSH_HOST_KEY_MISMATCH',
      { machine: input.machine },
      { details: { pinned: input.pinned, received: ticket.hostKey.fingerprintSha256 } },
    );
  }
  if (ticket.status === 'waking') {
    // Not running within 20 s: connect anyway; the edge answers 4409/4503 and the driver retries before data.
    await waitUntilRunning(input.api, input.sandboxId, new AbortController().signal);
  }
  return ticket;
}

/** How the proxy ended → exit code (0 for a normal end) or the error to report. */
export function proxyOutcomeResult(outcome: ProxyOutcome): number | CliError {
  switch (outcome.kind) {
    case 'closed':
    case 'signal':
      return 0;
    case 'bad-url':
      return cliError('SSH_BAD_WS_URL');
    case 'ticket-error':
      return toCliError(outcome.error);
    case 'close': {
      const details = { closeCode: outcome.code, afterData: outcome.afterData };
      switch (outcome.code) {
        case 4401:
          return cliError('SSH_UNAUTHORIZED', undefined, { details });
        case 4408:
          return cliError('SSH_MAX_DURATION', undefined, { details });
        case 4409:
          return cliError('SSH_MACHINE_PAUSED', undefined, { details });
        case 4411:
          return cliError('SSH_IDLE', undefined, { details });
        case 4429:
          return cliError('SSH_CONNECTION_LIMIT', undefined, { details });
        case 4503:
          return cliError('SSH_NOT_SUPPORTED', undefined, { details });
        default:
          return cliError('SSH_CONNECTION_LOST', { code: outcome.code }, { details });
      }
    }
    default:
      return cliError('INTERNAL');
  }
}

async function runProxy(ctx: CommandContext): Promise<number> {
  const ref = ctx.args.positionals[0];
  if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<ad>' : '<name>' });
  const stdio = ctx.ssh.stdio;
  if (stdio === null || ctx.stdinIsTTY) throw cliError('SSH_PROXY_NEEDS_PIPE');
  const createSocket = ctx.createSocket;
  if (createSocket === null) throw cliError('SSH_WEBSOCKET_UNAVAILABLE', { current: ctx.nodeVersion });

  const api = await ctx.services.api();
  const { apiUrl } = await ctx.services.config();
  // The generated config passes the machine id: no lookup by name on every connection.
  const sandboxId = SANDBOX_ID_PATTERN.test(ref) ? ref : (await resolveMachine(api, ref)).id;
  const paths = sshPaths(ctx.homedir, ctx.platform);
  const knownHosts = await readPrivateFile(paths.knownHosts, 'config', (m) => ctx.out.warn(m[ctx.lang]));
  const pinned = knownHosts === null ? null : pinnedFingerprint(knownHosts, sandboxId);
  if (pinned === null) throw cliError('SSH_HOST_KEY_UNKNOWN', { file: paths.knownHosts, machine: ref });

  const { now, sleep } = ctx.ssh;
  const deadline = now() + SSH_READY_BUDGET_MS;
  const issue = () => issueSshTicket({ api, sandboxId, machine: ref, pinned, deadline, now, sleep });
  const first = await issue();
  const driver = new SshProxyDriver(
    {
      stdio,
      createSocket,
      apiUrl,
      issueTicket: issue,
      retryDeadline: deadline,
      now,
      sleep,
      debug: (line) => ctx.out.debug(line),
    },
    first,
  );
  const result = proxyOutcomeResult(await driver.run());
  if (typeof result === 'number') return result;
  throw result;
}

export const sshProxyCommand: CommandSpec = {
  name: 'ssh-proxy',
  summary: {
    tr: 'ssh ProxyCommand’i: SSH baytlarını makineye taşır (hb ssh-config yazar; elle çalıştırılmaz)',
    en: 'ssh ProxyCommand: carries SSH bytes to a machine (written by hb ssh-config; not run by hand)',
  },
  usage: 'ssh-proxy <ad|id>',
  examples: ['hb ssh-proxy web'],
  notes: {
    tr: 'stdin/stdout SSH baytlarıdır; mesajlar stderr’e tek satır yazılır. Bağlanmadan önce makinenin host anahtarını ~/.hb/ssh/known_hosts kaydıyla karşılaştırır, uyuşmazsa bağlanmaz. Makine hazırlanırken 60 sn’ye kadar bekler. Anahtar kapsamı: machines:exec.',
    en: 'stdin/stdout carry SSH bytes; messages go to stderr as one line. Before connecting it compares the machine host key with the ~/.hb/ssh/known_hosts entry and does not connect on a mismatch. Waits up to 60 s while the machine gets ready. Key scope: machines:exec.',
  },
  maxPositionals: 1,
  async run(ctx) {
    try {
      return await runProxy(ctx);
    } catch (error) {
      // ssh shows our stderr as is: one line, never the two-line error block.
      const failure = toCliError(error);
      const line = redactSecrets(failure.messageIn(ctx.lang).replace(/\s*\n\s*/g, ' '));
      ctx.out.raw('stderr', `hb ssh-proxy: ${line} [${failure.code}]\n`);
      return failure.exitCode;
    }
  },
};

/** Resumes a paused machine explicitly (an editor reconnect never does) and waits until it runs. */
async function ensureRunning(ctx: CommandContext, api: ApiClient, machine: Machine): Promise<void> {
  if (machine.status !== 'paused') return;
  ctx.out.info(
    ctx.lang === 'tr' ? `Makine devam ettiriliyor: ${machine.name}` : `Resuming the machine: ${machine.name}`,
  );
  await api.post(apiPath`/sandboxes/${machine.id}/resume`, parseMachine);
  await waitUntilRunning(api, machine.id, new AbortController().signal, RESUME_WAIT_MS);
}

export const sshCommand: CommandSpec = {
  name: 'ssh',
  summary: {
    tr: 'Makineye sistemdeki ssh ile bağlanır (kabuk ya da verilen komut)',
    en: 'Connect to a machine with the system ssh (a shell or the given command)',
  },
  usage: 'ssh <ad> [-- <komut> [argüman...]]',
  examples: ['hb ssh web', 'hb ssh web -- uname -a', 'hb ssh web -- tmux attach'],
  notes: {
    tr: 'Duraklatılmış makineyi önce devam ettirir, makinenin SSH kaydını ~/.hb/ssh altında yeniler, sonra ssh -F ~/.hb/ssh/config hb-<ad> çalıştırır. OpenSSH istemcisi gerekir. Çıkış kodu ssh’ınkidir; CLI tarafındaki hatalar 125 ile biter. Anahtar kapsamı: machines:exec.',
    en: 'Resumes a paused machine first, refreshes its SSH entry under ~/.hb/ssh, then runs ssh -F ~/.hb/ssh/config hb-<name>. Needs the OpenSSH client. The exit code is ssh’s; CLI-side failures exit 125. Key scope: machines:exec.',
  },
  maxPositionals: 1,
  passthroughExit: true,
  async run(ctx) {
    const ref = ctx.args.positionals[0];
    if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<ad>' : '<name>' });
    if (ctx.out.json) throw cliError('CONFLICTING_OPTIONS', { first: 'ssh', second: '--json' });
    if (ctx.args.rest.length > 0 && ctx.args.rest.every((part) => part.trim() === '')) {
      throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '-- <komut>' : '-- <command>' });
    }
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    await ensureRunning(ctx, api, machine);
    const setup = await refreshSshSetup(ctx, { machine });
    const args = ['-F', setup.paths.config];
    // A command gets a terminal when we have one (ssh gives none to a command by itself).
    if (ctx.args.rest.length > 0 && ctx.stdinIsTTY) args.push('-t');
    args.push('--', hostAlias(machine.name), ...ctx.args.rest);

    let finished: () => void = () => undefined;
    const exited = new Promise<void>((resolve) => {
      finished = resolve;
    });
    // Ctrl+C reaches ssh as well: let it end before the CLI exits.
    const removeInterrupt = ctx.onInterrupt(() => exited);
    let result: { code: number | null; signal: string | null };
    try {
      result = await ctx.ssh.spawnInteractive('ssh', args);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw cliError('SSH_CLIENT_NOT_FOUND');
      throw error;
    } finally {
      finished();
      removeInterrupt();
    }
    return remoteExitCode(result.code, result.signal);
  },
};

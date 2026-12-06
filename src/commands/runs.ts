import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { booleanValue, listValue, stringValue } from '../args/parse';
import {
  AGENTS,
  isFinalRun,
  listRuns,
  parseAgentRun,
  RUN_ID_PATTERN,
  SIZES,
  startRun,
  type AgentRun,
} from '../api/agent-runs';
import {
  getGroup,
  GROUP_ID_PATTERN,
  GROUP_MAX_AGENTS,
  GROUP_MIN_AGENTS,
  startGroup,
  type AgentRunGroup,
} from '../api/agent-run-groups';
import { readEvents, SSE_DATA_ENCODING_HEADER, streamEncoding } from '../api/exec';
import { CliError, cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { formatDateTime, renderFields, renderTable } from '../format';
import { apiPath, type ApiClient } from '../http/client';
import type { Lang, Localized } from '../i18n';
import { formatKurus } from './credits';
import type { CommandContext, CommandSpec } from './types';

/** Longest task text (the API checks again). */
const MAX_TASK_CHARS = 8000;
/** Longest `--timeout` in minutes (the API caps a run at 1 hour). */
const MAX_TIMEOUT_MINUTES = 60;
/** The CLI waits this long beyond the run's own time limit before it gives up following (the server ends it itself). */
const FOLLOW_GRACE_MINUTES = 30;
/** How many times `--follow` tries to open the live output before it only polls (409: another server runs it). */
const STREAM_ATTEMPTS = 3;

/** `--follow` polling interval. Mutable so tests do not have to wait. */
export const RUN_FOLLOW = { intervalMs: 2000 };

const STATUS_LABEL: Readonly<Record<string, Localized>> = {
  queued: { tr: 'sırada', en: 'queued' },
  provisioning: { tr: 'makine hazırlanıyor', en: 'preparing the machine' },
  installing: { tr: 'ajan kuruluyor', en: 'installing the agent' },
  cloning: { tr: 'repo indiriliyor', en: 'cloning the repository' },
  running: { tr: 'çalışıyor', en: 'running' },
  succeeded: { tr: 'başarılı', en: 'succeeded' },
  failed: { tr: 'başarısız', en: 'failed' },
  timed_out: { tr: 'süre doldu', en: 'timed out' },
  cancelled: { tr: 'iptal edildi', en: 'cancelled' },
};

function runStatus(status: string, lang: Lang): string {
  return STATUS_LABEL[status]?.[lang] ?? status;
}

function runIdArg(ctx: CommandContext): string {
  const id = ctx.args.positionals[0];
  if (id === undefined) throw cliError('MISSING_ARGUMENT', { name: '<id>' });
  if (!RUN_ID_PATTERN.test(id)) throw cliError('RUN_ID_INVALID', { value: id.slice(0, 80) });
  return id;
}

/** `--task <text>` or `--task @file` (the file is read as UTF-8). */
export async function readTask(raw: string): Promise<string> {
  let text = raw;
  if (raw.startsWith('@')) {
    const path = raw.slice(1);
    if (path === '') throw cliError('MISSING_ARGUMENT', { name: '--task @<dosya|file>' });
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw cliError('CP_LOCAL_NOT_FOUND', { path });
      throw cliError('RUN_TASK_FILE_UNREADABLE', { path, reason: code ?? 'read error' }, { cause: error });
    }
  }
  const task = text.trim();
  if (task === '') throw cliError('MISSING_ARGUMENT', { name: '--task' });
  if (task.length > MAX_TASK_CHARS) {
    throw cliError('RUN_TASK_TOO_LONG', { limit: MAX_TASK_CHARS, size: task.length });
  }
  return task;
}

function timeoutMinutes(ctx: CommandContext): number | undefined {
  const raw = stringValue(ctx.args.values, 'timeout');
  if (raw === undefined) return undefined;
  if (!/^\d{1,2}$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_TIMEOUT_MINUTES) {
    throw cliError('INVALID_OPTION_VALUE', { option: '--timeout', value: raw, allowed: `1–${MAX_TIMEOUT_MINUTES}` });
  }
  return Number(raw);
}

/** `--agents claude-code,codex`: 2 to 4 different known agents. */
function parseAgentsOption(raw: string): string[] {
  const list = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  const known = list.every((item) => (AGENTS as readonly string[]).includes(item));
  if (!known || list.length < GROUP_MIN_AGENTS || list.length > GROUP_MAX_AGENTS || new Set(list).size !== list.length) {
    throw cliError('AGENTS_INVALID', { value: raw.slice(0, 80), allowed: AGENTS.join(', ') });
  }
  return list;
}

function getRun(api: ApiClient, id: string): Promise<AgentRun> {
  return api.get(apiPath`/agent-runs/${id}`, parseAgentRun);
}

/**
 * Reads the live output of a run until its command ends. True when the `exit` event arrived; false when the stream
 * could not be opened (409: the command has not started or runs on another server), broke, or ended without `exit`.
 */
async function streamOutput(ctx: CommandContext, api: ApiClient, id: string): Promise<boolean> {
  try {
    const response = await api.openStream(apiPath`/agent-runs/${id}/output`, {
      headers: { [SSE_DATA_ENCODING_HEADER]: 'json' },
      timeoutMs: 20_000,
    });
    for await (const event of readEvents(response.body, streamEncoding(response))) {
      if (event.type === 'stdout' || event.type === 'stderr') ctx.out.raw(event.type, event.data);
      else if (event.type === 'exit') return true;
      else if (event.type === 'error') return false;
    }
    return false;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError')
      throw cliError('INTERRUPTED', undefined, { cause: error });
    ctx.out.debug(`run output stream failed: ${error instanceof CliError ? error.code : 'error'}`);
    return false;
  }
}

/**
 * Waits for the run to end. In human mode the status changes go to stderr and the command output is streamed to
 * stdout once the agent runs; when the live output is not available the stored tail is printed at the end. With
 * `--json` nothing is streamed (one document at the end). Ctrl+C only detaches: the run keeps going on the server.
 */
async function follow(ctx: CommandContext, api: ApiClient, initial: AgentRun): Promise<AgentRun> {
  const removeInterrupt = ctx.onInterrupt(async () => {
    ctx.out.info(
      ctx.lang === 'tr'
        ? `Takip bırakıldı; çalıştırma sunucuda sürüyor: hb runs show ${initial.id} · durdurmak için: hb runs cancel ${initial.id}`
        : `Stopped following; the run keeps going on the server: hb runs show ${initial.id} · to stop it: hb runs cancel ${initial.id}`,
    );
  });
  const minutes = initial.timeoutMinutes + FOLLOW_GRACE_MINUTES;
  const deadline = Date.now() + minutes * 60_000;
  let run = initial;
  let shown = '';
  let streamed = false;
  let attempts = 0;
  try {
    while (!isFinalRun(run)) {
      if (run.status !== shown) {
        shown = run.status;
        if (!ctx.out.json) {
          ctx.out.info(
            ctx.lang === 'tr' ? `Durum: ${runStatus(run.status, 'tr')}` : `Status: ${runStatus(run.status, 'en')}`,
          );
        }
      }
      if (Date.now() >= deadline) throw cliError('AGENT_RUN_FOLLOW_TIMEOUT', { id: run.id, minutes });
      if (run.status === 'running' && !ctx.out.json && !streamed && attempts < STREAM_ATTEMPTS) {
        attempts += 1;
        streamed = await streamOutput(ctx, api, run.id);
        run = await getRun(api, run.id);
        continue;
      }
      await sleep(RUN_FOLLOW.intervalMs);
      run = await getRun(api, run.id);
    }
  } finally {
    removeInterrupt();
  }
  if (!streamed && !ctx.out.json && run.outputTail !== null && run.outputTail !== '') {
    ctx.out.raw('stdout', run.outputTail.endsWith('\n') ? run.outputTail : `${run.outputTail}\n`);
  }
  return run;
}

function summary(run: AgentRun, lang: Lang): string {
  const fields: Array<readonly [string, string]> = [
    [lang === 'tr' ? 'Çalıştırma' : 'Run', run.id],
    [lang === 'tr' ? 'Durum' : 'Status', runStatus(run.status, lang)],
    [lang === 'tr' ? 'Ajan' : 'Agent', run.agent],
    ['Repo', run.repoUrl + (run.branch === null ? '' : ` (${run.branch})`)],
    [lang === 'tr' ? 'Boyut' : 'Size', run.size],
    [
      lang === 'tr' ? 'Süre sınırı' : 'Time limit',
      lang === 'tr' ? `${run.timeoutMinutes} dk` : `${run.timeoutMinutes} min`,
    ],
    ['Secret', run.secrets.length === 0 ? '-' : run.secrets.join(', ')],
    [lang === 'tr' ? 'Makine' : 'Machine', run.machineId ?? '-'],
    [lang === 'tr' ? 'Başladı' : 'Started', run.startedAt === null ? '-' : formatDateTime(run.startedAt, lang)],
    [lang === 'tr' ? 'Bitti' : 'Finished', run.finishedAt === null ? '-' : formatDateTime(run.finishedAt, lang)],
  ];
  if (run.failureReason !== null) fields.push([lang === 'tr' ? 'Neden' : 'Reason', run.failureReason]);
  if (run.exitCode !== null) fields.push([lang === 'tr' ? 'Çıkış kodu' : 'Exit code', String(run.exitCode)]);
  if (run.changedFiles !== null)
    fields.push([lang === 'tr' ? 'Değişen dosya' : 'Changed files', String(run.changedFiles)]);
  const lines = [renderFields(fields)];
  if (run.diffStat !== null && run.diffStat !== '') lines.push('', run.diffStat);
  return lines.join('\n');
}

/** After `--follow`: the human result, then the error of a run that did not succeed (exit 6). */
function finish(ctx: CommandContext, run: AgentRun): number {
  ctx.out.result(summary(run, ctx.lang), run.raw);
  if (run.status === 'succeeded') return ExitCode.OK;
  const details = { runId: run.id, status: run.status, failureReason: run.failureReason };
  if (run.status === 'timed_out') throw cliError('AGENT_RUN_TIMED_OUT', { id: run.id }, { details });
  if (run.status === 'cancelled') throw cliError('AGENT_RUN_CANCELLED', { id: run.id }, { details });
  throw cliError('AGENT_RUN_FAILED', { id: run.id, reason: run.failureReason ?? '-' }, { details });
}

export const runCommand: CommandSpec = {
  name: 'run',
  summary: {
    tr: 'Bir repoda ajan çalıştırır (yeni makinede, görevi başsız yapar); çalıştırma kimliğini stdout’a yazar',
    en: 'Run an agent on a repository (on a new machine, the task headless); prints the run id on stdout',
  },
  usage: 'run --repo <adres> --task <metin|@dosya> (--agent <ajan> | --agents <ajan,ajan,...>) [seçenekler]',
  examples: [
    'hb run --repo https://github.com/acme/web --task "Fix the failing test" --agent claude-code --secret ANTHROPIC_API_KEY --follow',
    'hb run --repo https://github.com/acme/web --task @task.md --agent codex --secret OPENAI_API_KEY --size medium --destroy',
    'hb run --repo https://github.com/acme/web --task "Fix the failing test" --agents claude-code,codex --secret ANTHROPIC_API_KEY --secret OPENAI_API_KEY',
    'hb runs ls',
  ],
  notes: {
    tr: 'Yalnız herkese açık repolar (github.com, gitlab.com, bitbucket.org; https). Ajanın API anahtarı, panelde kayıtlı bir secret’tır ve yalnız adıyla verilir (--secret ANTHROPIC_API_KEY); ajan ve repodaki kod anahtarı okuyabilir, bu yüzden sınırlı, ayrı bir anahtar kullan. --follow çıktıyı akıtır ve çalıştırma bitince çıkar (başarılıysa 0, değilse 6). Ctrl+C yalnız takibi bırakır; durdurmak için hb runs cancel. API anahtarında agent_runs:write kapsamı gerekir. --agents ile (2–4 farklı ajan, virgülle) aynı görev her ajana ayrı bir makinede verilir ve bir karşılaştırma kimliği yazılır; sonuçlar yan yana: hb runs compare <kimlik>. Toplam makine, bakiye ve harcama sınırı önceden denetlenir; hepsi sığmıyorsa hiçbiri başlamaz (sıraya alma yok). --agents ile --follow kullanılamaz.',
    en: 'Public repositories only (github.com, gitlab.com, bitbucket.org; https). The agent’s API key is a secret saved in the panel and is given by name only (--secret ANTHROPIC_API_KEY); the agent and the code in the repository can read the key, so use a limited, separate one. --follow streams the output and exits when the run ends (0 if it succeeded, 6 otherwise). Ctrl+C only stops following; to stop the run use hb runs cancel. An API key needs the agent_runs:write scope. With --agents (2–4 different agents, comma separated) the same task goes to every agent on its own machine and a comparison id is printed; results side by side: hb runs compare <id>. The total machines, the balance and the spend budget are checked first; if not all fit, none starts (no queueing). --agents cannot be used with --follow.',
  },
  maxPositionals: 0,
  options: {
    repo: {
      type: 'string',
      valueName: 'adres',
      description: { tr: 'Herkese açık repo adresi (https)', en: 'Public repository address (https)' },
    },
    task: {
      type: 'string',
      valueName: 'metin|@dosya',
      description: {
        tr: `Ajanın yapacağı iş; @dosya ile dosyadan okunur (en çok ${MAX_TASK_CHARS} karakter)`,
        en: `What the agent should do; @file reads it from a file (at most ${MAX_TASK_CHARS} characters)`,
      },
    },
    agent: {
      type: 'string',
      valueName: 'ajan',
      choices: AGENTS,
      description: { tr: `Ajan: ${AGENTS.join(', ')}`, en: `Agent: ${AGENTS.join(', ')}` },
    },
    agents: {
      type: 'string',
      valueName: 'ajan,ajan',
      description: {
        tr: `Aynı görevi 2–4 farklı ajana birlikte ver (virgülle: ${AGENTS.join(', ')}); karşılaştırma oluşturur`,
        en: `Give the same task to 2–4 different agents (comma separated: ${AGENTS.join(', ')}); creates a comparison`,
      },
    },
    branch: {
      type: 'string',
      valueName: 'dal',
      description: {
        tr: 'İndirilecek dal (verilmezse varsayılan dal)',
        en: 'Branch to clone (the default branch when omitted)',
      },
    },
    secret: {
      type: 'string',
      valueName: 'AD',
      repeatable: true,
      description: {
        tr: 'Ajana verilecek secret’ın adı (tekrarlanabilir, en çok 10); değer gönderilmez',
        en: 'Name of a secret to give the agent (repeatable, at most 10); the value is never sent',
      },
    },
    size: {
      type: 'string',
      valueName: 'boyut',
      choices: SIZES,
      description: { tr: 'Makine boyutu (varsayılan small)', en: 'Machine size (default small)' },
    },
    timeout: {
      type: 'string',
      valueName: 'dk',
      description: {
        tr: `Ajan adımının süre sınırı, dakika (1–${MAX_TIMEOUT_MINUTES}, varsayılan 30)`,
        en: `Time limit of the agent step in minutes (1–${MAX_TIMEOUT_MINUTES}, default 30)`,
      },
    },
    destroy: {
      type: 'boolean',
      description: {
        tr: 'Çalıştırma bitince makineyi sil (varsayılan: duraklat)',
        en: 'Delete the machine when the run ends (default: pause it)',
      },
    },
    follow: {
      type: 'boolean',
      description: {
        tr: 'Çıktıyı akıt ve çalıştırma bitene kadar bekle',
        en: 'Stream the output and wait until the run ends',
      },
    },
  },
  async run(ctx) {
    const repo = stringValue(ctx.args.values, 'repo');
    if (repo === undefined) throw cliError('MISSING_ARGUMENT', { name: '--repo' });
    const rawTask = stringValue(ctx.args.values, 'task');
    if (rawTask === undefined) throw cliError('MISSING_ARGUMENT', { name: '--task' });
    const agent = stringValue(ctx.args.values, 'agent');
    const rawAgents = stringValue(ctx.args.values, 'agents');
    if (agent !== undefined && rawAgents !== undefined) {
      throw cliError('CONFLICTING_OPTIONS', { first: '--agent', second: '--agents' });
    }
    if (agent === undefined && rawAgents === undefined) throw cliError('MISSING_ARGUMENT', { name: '--agent' });
    if (rawAgents !== undefined && booleanValue(ctx.args.values, 'follow')) {
      throw cliError('CONFLICTING_OPTIONS', { first: '--agents', second: '--follow' });
    }
    const agents = rawAgents === undefined ? undefined : parseAgentsOption(rawAgents);
    const task = await readTask(rawTask);
    const minutes = timeoutMinutes(ctx);
    const branch = stringValue(ctx.args.values, 'branch');
    const size = stringValue(ctx.args.values, 'size');
    const secrets = listValue(ctx.args, 'secret');

    const api = await ctx.services.api();
    if (agents !== undefined) {
      const group = await startGroup(api, {
        repoUrl: repo,
        task,
        agents,
        ...(branch === undefined ? {} : { branch }),
        ...(secrets.length === 0 ? {} : { secrets: [...secrets] }),
        ...(size === undefined ? {} : { size }),
        ...(minutes === undefined ? {} : { timeoutMinutes: minutes }),
        ...(booleanValue(ctx.args.values, 'destroy') ? { destroyOnFinish: true } : {}),
      });
      if (!ctx.out.json) {
        ctx.out.info(
          ctx.lang === 'tr'
            ? `Karşılaştırma başlatıldı: ${group.id} (${agents.length} ajan). Sonuçlar: hb runs compare ${group.id}`
            : `Comparison started: ${group.id} (${agents.length} agents). Results: hb runs compare ${group.id}`,
        );
      }
      ctx.out.result(group.id, group.raw);
      return ExitCode.OK;
    }
    const queued = await startRun(api, {
      repoUrl: repo,
      task,
      agent: agent as string,
      ...(branch === undefined ? {} : { branch }),
      ...(secrets.length === 0 ? {} : { secrets: [...secrets] }),
      ...(size === undefined ? {} : { size }),
      ...(minutes === undefined ? {} : { timeoutMinutes: minutes }),
      ...(booleanValue(ctx.args.values, 'destroy') ? { destroyOnFinish: true } : {}),
    });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Çalıştırma sıraya alındı: ${queued.id}. Durum: hb runs show ${queued.id} · çıktı: hb runs logs ${queued.id} · iptal: hb runs cancel ${queued.id}`
          : `Run queued: ${queued.id}. Status: hb runs show ${queued.id} · output: hb runs logs ${queued.id} · cancel: hb runs cancel ${queued.id}`,
      );
    }
    if (!booleanValue(ctx.args.values, 'follow')) {
      ctx.out.result(queued.id, queued.raw);
      return ExitCode.OK;
    }
    return finish(ctx, await follow(ctx, api, queued));
  },
};

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: { tr: 'Ajan çalıştırmalarını listeler (yeniden eskiye)', en: 'List agent runs (newest first)' },
  usage: 'runs ls [--status <durum>] [--agent <ajan>] [--limit <n>]',
  examples: ['hb runs ls', 'hb runs ls --status running', 'hb runs ls --json'],
  maxPositionals: 0,
  options: {
    status: {
      type: 'string',
      valueName: 'durum',
      choices: Object.keys(STATUS_LABEL),
      description: { tr: 'Duruma göre süz', en: 'Filter by status' },
    },
    agent: {
      type: 'string',
      valueName: 'ajan',
      choices: AGENTS,
      description: { tr: 'Ajana göre süz', en: 'Filter by agent' },
    },
    limit: {
      type: 'string',
      valueName: 'n',
      description: { tr: 'En çok kaç çalıştırma (1–200, varsayılan 20)', en: 'Most runs to show (1–200, default 20)' },
    },
  },
  async run(ctx) {
    const rawLimit = stringValue(ctx.args.values, 'limit');
    if (rawLimit !== undefined && (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 200)) {
      throw cliError('INVALID_OPTION_VALUE', { option: '--limit', value: rawLimit, allowed: '1–200' });
    }
    const status = stringValue(ctx.args.values, 'status');
    const agent = stringValue(ctx.args.values, 'agent');
    const api = await ctx.services.api();
    const runs = await listRuns(api, {
      max: rawLimit === undefined ? 20 : Number(rawLimit),
      ...(status === undefined ? {} : { status }),
      ...(agent === undefined ? {} : { agent }),
    });
    const { lang } = ctx;
    const human =
      runs.length === 0
        ? lang === 'tr'
          ? 'Henüz ajan çalıştırman yok. Başlatmak için: hb run --repo <adres> --task <metin> --agent <ajan>'
          : 'You have no agent runs yet. Start one: hb run --repo <address> --task <text> --agent <agent>'
        : renderTable(
            lang === 'tr'
              ? ['KİMLİK', 'AJAN', 'DURUM', 'REPO', 'OLUŞTURULMA']
              : ['ID', 'AGENT', 'STATUS', 'REPOSITORY', 'CREATED'],
            runs.map((r) => [
              r.id,
              r.agent,
              runStatus(r.status, lang),
              r.repoUrl.replace(/^https:\/\//, ''),
              formatDateTime(r.createdAt, lang),
            ]),
          );
    ctx.out.result(
      human,
      runs.map((r) => r.raw),
    );
  },
};

const showCommand: CommandSpec = {
  name: 'show',
  aliases: ['get'],
  summary: {
    tr: 'Bir çalıştırmanın durumunu ve sonucunu gösterir',
    en: 'Show the status and result of a run',
  },
  usage: 'runs show <id>',
  examples: [
    'hb runs show run_0f8e6c1a2b3c4d5e8f90123456789abc',
    'hb runs show run_0f8e6c1a2b3c4d5e8f90123456789abc --json',
  ],
  maxPositionals: 1,
  async run(ctx) {
    const id = runIdArg(ctx);
    const api = await ctx.services.api();
    const run = await getRun(api, id);
    ctx.out.result(summary(run, ctx.lang), run.raw);
  },
};

const cancelCommand: CommandSpec = {
  name: 'cancel',
  summary: {
    tr: 'Bitmemiş bir çalıştırmayı iptal eder (makine duraklatılır; --destroy ile açılmışsa silinir)',
    en: 'Cancel an unfinished run (the machine is paused; deleted if it was started with --destroy)',
  },
  usage: 'runs cancel <id>',
  examples: ['hb runs cancel run_0f8e6c1a2b3c4d5e8f90123456789abc'],
  notes: {
    tr: 'Sıradaki çalıştırma hemen iptal olur; başlamış olan birkaç saniyede. Bitmiş çalıştırma için 409 döner.',
    en: 'A queued run is cancelled at once; a started one within seconds. A finished run answers 409.',
  },
  maxPositionals: 1,
  async run(ctx) {
    const id = runIdArg(ctx);
    const api = await ctx.services.api();
    const run = await api.post(apiPath`/agent-runs/${id}/cancel`, parseAgentRun);
    ctx.out.result(
      ctx.lang === 'tr'
        ? `İptal istendi: ${run.id} (durum: ${runStatus(run.status, 'tr')})`
        : `Cancel requested: ${run.id} (status: ${runStatus(run.status, 'en')})`,
      run.raw,
    );
  },
};

const logsCommand: CommandSpec = {
  name: 'logs',
  summary: {
    tr: 'Çalıştırmanın çıktısını akıtır; bitmişse kayıtlı son kısmı yazar',
    en: 'Stream the output of a run; for a finished run prints the stored last part',
  },
  usage: 'runs logs <id>',
  examples: ['hb runs logs run_0f8e6c1a2b3c4d5e8f90123456789abc'],
  notes: {
    tr: 'Bilinen secret değerleri *** olarak maskelenir. Bitmemiş çalıştırmada ajan başlayana kadar bekler; --json ile çıktı bitince tek belge olarak gelir.',
    en: 'Known secret values are masked as ***. For an unfinished run it waits until the agent starts; with --json the output arrives as one document when the run ends.',
  },
  maxPositionals: 1,
  async run(ctx) {
    const id = runIdArg(ctx);
    const api = await ctx.services.api();
    const run = await follow(ctx, api, await getRun(api, id));
    if (ctx.out.json) ctx.out.jsonValue({ id: run.id, status: run.status, output: run.outputTail ?? '' });
  },
};

function groupIdArg(ctx: CommandContext): string {
  const id = ctx.args.positionals[0];
  if (id === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<grup>' : '<group>' });
  if (!GROUP_ID_PATTERN.test(id)) throw cliError('GROUP_ID_INVALID', { value: id.slice(0, 80) });
  return id;
}

function durationText(seconds: number | null, lang: Lang): string {
  if (seconds === null) return '-';
  if (seconds < 60) return lang === 'tr' ? `${seconds} sn` : `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return lang === 'tr' ? `${minutes} dk ${rest} sn` : `${minutes} min ${rest} s`;
}

/** The last line of `git diff --stat` ("3 files changed, 5 insertions(+)") is the one-line summary. */
function diffSummaryLine(diffStat: string | null): string {
  if (diffStat === null) return '-';
  const lines = diffStat
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.length === 0 ? '-' : (lines[lines.length - 1] as string);
}

function compareText(group: AgentRunGroup, lang: Lang): string {
  const tr = lang === 'tr';
  const head = renderFields([
    [tr ? 'Karşılaştırma' : 'Comparison', group.id],
    [tr ? 'Durum' : 'Status', group.status === 'running' ? (tr ? 'sürüyor' : 'running') : tr ? 'bitti' : 'finished'],
    ['Repo', group.repoUrl + (group.branch === null ? '' : ` (${group.branch})`)],
    [tr ? 'Görev' : 'Task', group.task.length > 80 ? `${group.task.slice(0, 77)}...` : group.task],
    [
      tr ? 'Toplam tahmini maliyet' : 'Total estimated cost',
      group.totalCostKurus === null ? '-' : formatKurus(group.totalCostKurus),
    ],
  ]);
  const table = renderTable(
    tr
      ? ['AJAN', 'DURUM', 'SÜRE', 'MALİYET', 'DOSYA', 'DEĞİŞİKLİK ÖZETİ', 'ÇIKIŞ', 'MAKİNE']
      : ['AGENT', 'STATUS', 'DURATION', 'COST', 'FILES', 'CHANGE SUMMARY', 'EXIT', 'MACHINE'],
    group.runs.map((run) => [
      run.agent,
      runStatus(run.status, lang),
      durationText(run.durationSeconds, lang),
      run.costKurus === null ? '-' : formatKurus(run.costKurus),
      run.changedFiles === null ? '-' : String(run.changedFiles),
      diffSummaryLine(run.diffStat),
      run.exitCode === null ? '-' : String(run.exitCode),
      run.machineId === null
        ? '-'
        : run.destroyOnFinish && isFinalRun(run)
          ? tr
            ? 'silindi'
            : 'deleted'
          : run.machineId,
    ]),
  );
  return `${head}\n\n${table}`;
}

const compareCommand: CommandSpec = {
  name: 'compare',
  summary: {
    tr: 'Bir ajan karşılaştırmasının sonuçlarını yan yana gösterir (süre, maliyet, değişen dosya, özet)',
    en: 'Show the results of an agent comparison side by side (duration, cost, changed files, summary)',
  },
  usage: 'runs compare <grup>',
  examples: ['hb runs compare rgrp_0f8e6c1a2b3c4d5e8f90123456789abc', 'hb runs compare rgrp_0f8e6c1a2b3c4d5e8f90123456789abc --json'],
  notes: {
    tr: 'Kimlik, hb run --agents çıktısındadır. Maliyet makine dakikası × güncel fiyat listesiyle hesaplanan bir tahmindir. Her ajanın çalıştırmasını ayrıca görmek için: hb runs show <id> (--json çıktısında run kimlikleri var). API anahtarında agent_runs:read kapsamı gerekir.',
    en: 'The id is printed by hb run --agents. The cost is an estimate (machine minutes × the current price list). To see one agent’s run on its own: hb runs show <id> (the run ids are in the --json output). An API key needs the agent_runs:read scope.',
  },
  maxPositionals: 1,
  async run(ctx) {
    const id = groupIdArg(ctx);
    const api = await ctx.services.api();
    const group = await getGroup(api, id);
    ctx.out.result(compareText(group, ctx.lang), group.raw);
  },
};

export const RUNS_SUBCOMMANDS: readonly CommandSpec[] = [
  listCommand,
  showCommand,
  cancelCommand,
  logsCommand,
  compareCommand,
];

export const runsCommand: CommandSpec = {
  name: 'runs',
  summary: {
    tr: 'Ajan çalıştırmaları (ls, show, cancel, logs, compare)',
    en: 'Agent runs (ls, show, cancel, logs, compare)',
  },
  usage: 'runs <alt komut> [id] [seçenekler]',
  examples: [
    'hb runs ls',
    'hb runs show run_0f8e6c1a2b3c4d5e8f90123456789abc',
    'hb runs logs run_0f8e6c1a2b3c4d5e8f90123456789abc',
  ],
  subcommands: RUNS_SUBCOMMANDS,
};

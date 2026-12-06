import { booleanValue, listValue, stringValue } from '../args/parse';
import { AGENTS, SIZES } from '../api/agent-runs';
import { resolveMachine } from '../api/resolve-machine';
import {
  hasFiveCronFields,
  parseSchedule,
  parseScheduleRun,
  parseScheduleRuns,
  parseSchedules,
  parseTriggerToken,
  SCHEDULE_COMMAND_MAX,
  SCHEDULE_DEFAULT_TIMEOUT_MINUTES,
  SCHEDULE_JOB_ID_PATTERN,
  SCHEDULE_AGENT_MIN_INTERVAL_MINUTES,
  SCHEDULE_NAME_MAX,
  SCHEDULE_TIMEOUT_MAX_MINUTES,
  type Schedule,
  type ScheduleRun,
} from '../api/schedules';
import { cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { formatDateTime, renderTable } from '../format';
import { apiPath } from '../http/client';
import type { Lang, Localized } from '../i18n';
import type { JsonObject } from '../json';
import { buildCommand } from './exec';
import { readTask } from './runs';
import type { CommandContext, CommandSpec } from './types';

/**
 * `hb schedules`: scheduled and triggered jobs of a machine — a cron expression (Istanbul time, at least 15
 * minutes apart) and a shell command the platform runs on the machine (`/sandboxes/:id/schedules`, `/schedules/:id…`).
 * Listing and history need `machines:read`; add, change, delete, run and the trigger token need `schedules:write`
 * and the owner or admin role. A job is named by its id (`sch_…`) or as `<machine>/<job name>`.
 */

const RUN_STATUS: Readonly<Record<string, Localized>> = {
  running: { tr: 'çalışıyor', en: 'running' },
  succeeded: { tr: 'başarılı', en: 'succeeded' },
  failed: { tr: 'başarısız', en: 'failed' },
  timed_out: { tr: 'süre aşıldı', en: 'timed out' },
  skipped: { tr: 'atlandı', en: 'skipped' },
};

const RUN_TRIGGER: Readonly<Record<string, Localized>> = {
  cron: { tr: 'zamanlayıcı', en: 'scheduler' },
  url: { tr: 'URL tetiği', en: 'URL trigger' },
  manual: { tr: 'elle', en: 'manual' },
};

function labelOf(table: Readonly<Record<string, Localized>>, key: string | null, lang: Lang): string {
  if (key === null) return '-';
  return table[key]?.[lang] ?? key;
}

function when(iso: string | null, lang: Lang): string {
  return iso === null ? '-' : formatDateTime(iso, lang);
}

function stateText(s: Schedule, lang: Lang): string {
  if (s.enabled) return lang === 'tr' ? 'etkin' : 'enabled';
  if (s.disabledReason === 'consecutive_failures') {
    return lang === 'tr' ? 'devre dışı (üst üste başarısız)' : 'disabled (failed in a row)';
  }
  return lang === 'tr' ? 'devre dışı' : 'disabled';
}

function repoOf(s: Schedule): string {
  return s.agent === null ? '-' : s.agent.repoUrl.replace(/^https:\/\//, '');
}

/** The agent jobs of the organization (`hb schedules ls --agent`): the repository and the agent instead of a command. */
export function renderAgentSchedules(schedules: readonly Schedule[], lang: Lang): string {
  if (schedules.length === 0) {
    return lang === 'tr'
      ? 'Zamanlanmış ajan işi yok. Eklemek için: hb schedules add-agent <ad> --cron "0 9 * * 1" --repo <adres> --task <metin> --agent <ajan>'
      : 'No scheduled agent jobs. Add one: hb schedules add-agent <name> --cron "0 9 * * 1" --repo <address> --task <text> --agent <agent>';
  }
  return renderTable(
    lang === 'tr'
      ? ['ID', 'AD', 'CRON', 'AJAN', 'REPO', 'SONRAKİ', 'SON DURUM', 'DURUM']
      : ['ID', 'NAME', 'CRON', 'AGENT', 'REPO', 'NEXT', 'LAST', 'STATE'],
    schedules.map((s) => [
      s.id,
      s.name,
      s.cron,
      s.agent?.agent ?? '-',
      repoOf(s),
      s.enabled ? when(s.nextRunAt, lang) : '-',
      labelOf(RUN_STATUS, s.lastStatus, lang),
      stateText(s, lang),
    ]),
  );
}

export function renderSchedules(schedules: readonly Schedule[], lang: Lang): string {
  if (schedules.length === 0) {
    return lang === 'tr'
      ? 'Makinede zamanlanmış iş yok. Eklemek için: hb schedules add <makine> <ad> --cron "0 3 * * *" -- <komut>'
      : 'The machine has no scheduled jobs. Add one: hb schedules add <machine> <name> --cron "0 3 * * *" -- <command>';
  }
  return renderTable(
    lang === 'tr'
      ? ['ID', 'AD', 'CRON', 'SONRAKİ', 'SON DURUM', 'DURUM']
      : ['ID', 'NAME', 'CRON', 'NEXT', 'LAST', 'STATE'],
    schedules.map((s) => [
      s.id,
      s.name,
      s.cron,
      s.enabled ? when(s.nextRunAt, lang) : '-',
      labelOf(RUN_STATUS, s.lastStatus, lang),
      stateText(s, lang),
    ]),
  );
}

export function renderRuns(runs: readonly ScheduleRun[], lang: Lang): string {
  if (runs.length === 0) {
    return lang === 'tr' ? 'Bu iş henüz çalışmadı.' : 'This job has not run yet.';
  }
  // An agent job's firing links to its agent run (hb runs show <id>) and may carry a pull request.
  const withAgent = runs.some((r) => r.agentRunId !== null);
  return renderTable(
    [
      ...(lang === 'tr'
        ? ['BAŞLANGIÇ', 'TETİKLEYEN', 'DURUM', 'ÇIKIŞ', 'SÜRE (sn)']
        : ['STARTED', 'TRIGGER', 'STATUS', 'EXIT', 'TIME (s)']),
      ...(withAgent ? [lang === 'tr' ? 'AJAN ÇALIŞTIRMASI' : 'AGENT RUN', 'PR'] : []),
    ],
    runs.map((r) => [
      when(r.startedAt, lang),
      labelOf(RUN_TRIGGER, r.trigger, lang),
      labelOf(RUN_STATUS, r.status, lang),
      r.exitCode === null ? '-' : String(r.exitCode),
      r.durationMs === null ? '-' : (r.durationMs / 1000).toFixed(1),
      ...(withAgent ? [r.agentRunId ?? '-', r.prUrl ?? '-'] : []),
    ]),
  );
}

function positional(ctx: CommandContext, index: number, nameTr: string, nameEn: string): string {
  const value = ctx.args.positionals[index];
  if (value === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? nameTr : nameEn });
  return value;
}

function noRest(ctx: CommandContext): void {
  const extra = ctx.args.rest[0];
  if (extra !== undefined) throw cliError('UNEXPECTED_ARGUMENT', { argument: extra });
}

/**
 * `sch_…` as is; `<machine>/<job name>` is looked up in the machine's list (names are unique per machine); a bare
 * `<job name>` (no slash) is an agent job, looked up in the organization's agent jobs.
 */
async function resolveJobId(ctx: CommandContext, ref: string): Promise<string> {
  if (SCHEDULE_JOB_ID_PATTERN.test(ref)) return ref;
  const slash = ref.lastIndexOf('/');
  if (ref !== '' && !ref.includes('/')) {
    const api = await ctx.services.api();
    const agentJobs = await api.get(apiPath`/schedules?kind=agent`, parseSchedules);
    const named = agentJobs.filter((job) => job.name === ref);
    const [first] = named;
    if (first === undefined) throw cliError('SCHEDULE_JOB_NOT_FOUND', { name: ref });
    if (named.length > 1) {
      throw cliError('INVALID_OPTION_VALUE', {
        option: ctx.lang === 'tr' ? '<iş>' : '<job>',
        value: ref,
        allowed: ctx.lang === 'tr' ? 'aynı adlı birden çok iş var; sch_… kimliğini kullan' : 'several jobs share this name; use the sch_… id',
      });
    }
    return first.id;
  }
  if (slash <= 0 || slash === ref.length - 1) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: ctx.lang === 'tr' ? '<iş>' : '<job>',
      value: ref,
      allowed:
        ctx.lang === 'tr'
          ? 'sch_… kimliği, <makine>/<iş adı> ya da ajan işi adı'
          : 'a sch_… id, <machine>/<job name> or an agent job name',
    });
  }
  const api = await ctx.services.api();
  const machine = await resolveMachine(api, ref.slice(0, slash));
  const jobs = await api.get(apiPath`/sandboxes/${machine.id}/schedules`, parseSchedules);
  const name = ref.slice(slash + 1);
  const found = jobs.filter((job) => job.name === name);
  const [only] = found;
  if (only === undefined) throw cliError('SCHEDULE_JOB_NOT_FOUND', { name: ref });
  if (found.length > 1) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: ctx.lang === 'tr' ? '<iş>' : '<job>',
      value: ref,
      allowed: ctx.lang === 'tr' ? 'aynı adlı birden çok iş var; sch_… kimliğini kullan' : 'several jobs share this name; use the sch_… id',
    });
  }
  return only.id;
}

function nameValue(ctx: CommandContext, name: string): string {
  const trimmed = name.trim();
  if (trimmed === '' || trimmed.length > SCHEDULE_NAME_MAX) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: ctx.lang === 'tr' ? '<ad>' : '<name>',
      value: name,
      allowed: `1–${SCHEDULE_NAME_MAX}`,
    });
  }
  return trimmed;
}

function cronValue(ctx: CommandContext): string | undefined {
  const cron = stringValue(ctx.args.values, 'cron');
  if (cron !== undefined && !hasFiveCronFields(cron)) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: '--cron',
      value: cron,
      allowed:
        ctx.lang === 'tr' ? '5 alan: dakika saat gün ay haftanın-günü' : '5 fields: minute hour day month weekday',
    });
  }
  return cron === undefined ? undefined : cron.trim().replace(/\s+/g, ' ');
}

function timeoutValue(ctx: CommandContext): number | undefined {
  const raw = stringValue(ctx.args.values, 'timeout');
  if (raw === undefined) return undefined;
  if (!/^\d{1,2}$/.test(raw) || Number(raw) < 1 || Number(raw) > SCHEDULE_TIMEOUT_MAX_MINUTES) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: '--timeout',
      value: raw,
      allowed: `1–${SCHEDULE_TIMEOUT_MAX_MINUTES}`,
    });
  }
  return Number(raw);
}

/** The command of add / edit: `--command <komut>` or everything after `--` (one argument = a shell line). */
function commandValue(ctx: CommandContext): string | undefined {
  const option = stringValue(ctx.args.values, 'command');
  const rest = ctx.args.rest;
  if (option !== undefined && rest.length > 0) {
    throw cliError('CONFLICTING_OPTIONS', { first: '--command', second: '--' });
  }
  const command = option ?? (rest.length > 0 ? buildCommand(rest) : undefined);
  if (command !== undefined && (command.trim() === '' || command.length > SCHEDULE_COMMAND_MAX)) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: '--command',
      value: command.length > 40 ? `${command.slice(0, 39)}…` : command,
      allowed: `1–${SCHEDULE_COMMAND_MAX}`,
    });
  }
  return command;
}

const CRON_OPTION = {
  type: 'string',
  valueName: 'cron',
  description: {
    tr: '5 alanlı cron, İstanbul saati; en kısa aralık 15 dakika (ör. "0 3 * * *")',
    en: '5-field cron in Istanbul time; shortest interval 15 minutes (e.g. "0 3 * * *")',
  },
} as const;

const TIMEOUT_OPTION = {
  type: 'string',
  valueName: 'dakika',
  description: {
    tr: `Bir çalıştırmanın süre sınırı, dakika (1–${SCHEDULE_TIMEOUT_MAX_MINUTES}; varsayılan ${SCHEDULE_DEFAULT_TIMEOUT_MINUTES})`,
    en: `Time limit of one run in minutes (1–${SCHEDULE_TIMEOUT_MAX_MINUTES}; default ${SCHEDULE_DEFAULT_TIMEOUT_MINUTES})`,
  },
} as const;

const COMMAND_OPTION = {
  type: 'string',
  valueName: 'komut',
  description: {
    tr: 'Çalıştırılacak kabuk komutları (sh ile, /workspace içinde); "--" sonrasına da yazılabilir',
    en: 'Shell commands to run (with sh, in /workspace); can also follow "--"',
  },
} as const;

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: {
    tr: 'Makinenin zamanlanmış işlerini (ya da --agent ile organizasyonun ajan işlerini) listeler',
    en: 'List the scheduled jobs of a machine (or, with --agent, the organization’s agent jobs)',
  },
  usage: 'schedules ls <makine> | schedules ls --agent',
  examples: ['hb schedules ls web', 'hb schedules ls web --json', 'hb schedules ls --agent'],
  maxPositionals: 1,
  options: {
    agent: {
      type: 'boolean',
      description: {
        tr: 'Makine yerine organizasyonun zamanlanmış ajan işlerini listele (makine verilmez)',
        en: 'List the organization’s scheduled agent jobs instead of a machine’s (no machine is given)',
      },
    },
  },
  async run(ctx) {
    noRest(ctx);
    const api = await ctx.services.api();
    if (booleanValue(ctx.args.values, 'agent')) {
      if (ctx.args.positionals[0] !== undefined) {
        throw cliError('CONFLICTING_OPTIONS', { first: '--agent', second: ctx.lang === 'tr' ? '<makine>' : '<machine>' });
      }
      const agentJobs = await api.get(apiPath`/schedules?kind=agent`, parseSchedules);
      ctx.out.result(
        renderAgentSchedules(agentJobs, ctx.lang),
        agentJobs.map((j) => j.raw),
      );
      return;
    }
    const machine = await resolveMachine(api, positional(ctx, 0, '<makine>', '<machine>'));
    const jobs = await api.get(apiPath`/sandboxes/${machine.id}/schedules`, parseSchedules);
    ctx.out.result(
      renderSchedules(jobs, ctx.lang),
      jobs.map((j) => j.raw),
    );
  },
};

const addCommand: CommandSpec = {
  name: 'add',
  aliases: ['create'],
  summary: {
    tr: 'Makineye zamanlanmış iş ekler',
    en: 'Add a scheduled job to a machine',
  },
  usage: 'schedules add <makine> <ad> --cron <cron> [--timeout <dakika>] -- <komut>...',
  examples: [
    'hb schedules add web yedek --cron "0 3 * * *" -- "cd /workspace/app && npm run backup"',
    'hb schedules add web temizlik --cron "*/30 * * * *" --timeout 10 --command "rm -rf /tmp/cache"',
  ],
  notes: {
    tr: 'Komut bir betik dosyasına yazılıp sh ile çalışma alanında çalıştırılır; secret’lar hb exec’teki gibi gelir. Duraklatılmış makine iş için uyandırılır, iş bitince yeniden duraklatılır. Organizasyon başına en fazla 5 iş; yeni organizasyonlarda ilk 7 gün kapalıdır. Üst üste 3 başarısız çalıştırma işi devre dışı bırakır.',
    en: 'The command is written to a script file and run with sh in the workspace; secrets arrive as for hb exec. A paused machine is resumed for the job and paused again when it ends. At most 5 jobs per organization; closed during the first 7 days of a new organization. 3 failed runs in a row disable the job.',
  },
  maxPositionals: 2,
  options: { cron: CRON_OPTION, timeout: TIMEOUT_OPTION, command: COMMAND_OPTION },
  async run(ctx) {
    const ref = positional(ctx, 0, '<makine>', '<machine>');
    const name = nameValue(ctx, positional(ctx, 1, '<ad>', '<name>'));
    const cron = cronValue(ctx);
    if (cron === undefined) throw cliError('MISSING_ARGUMENT', { name: '--cron' });
    const command = commandValue(ctx);
    if (command === undefined) {
      throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<komut>' : '<command>' });
    }
    const timeoutMinutes = timeoutValue(ctx);
    const body: JsonObject = { name, cron, command };
    if (timeoutMinutes !== undefined) body.timeoutMinutes = timeoutMinutes;
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const job = await api.post(apiPath`/sandboxes/${machine.id}/schedules`, parseSchedule, { body });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Zamanlanmış iş eklendi. Sonraki çalışma: ${when(job.nextRunAt, ctx.lang)}`
          : `Scheduled job added. Next run: ${when(job.nextRunAt, ctx.lang)}`,
      );
    }
    ctx.out.result(job.id, job.raw);
  },
};

const addAgentCommand: CommandSpec = {
  name: 'add-agent',
  summary: {
    tr: 'Zamanlanmış ajan işi ekler: her çalışmada yeni makinede bir ajan çalışır (en kısa aralık 1 saat)',
    en: 'Add a scheduled agent job: on every run an agent works in a new machine (shortest interval 1 hour)',
  },
  usage:
    'schedules add-agent <ad> --cron <cron> --repo <adres> --task <metin|@dosya> --agent <ajan> [--branch <dal>] [--secret <AD>]... [--size <boyut>] [--timeout <dakika>]',
  examples: [
    'hb schedules add-agent haftalik --cron "0 9 * * 1" --repo https://github.com/acme/web --task "Check dependencies and open a PR for safe updates" --agent claude-code --secret ANTHROPIC_API_KEY',
    'hb schedules add-agent gece --cron "0 2 * * *" --repo https://github.com/acme/web --task @task.md --agent codex --secret OPENAI_API_KEY --size medium',
  ],
  notes: {
    tr: 'Her çalışmada ajan çalıştırmasıyla aynı kurallarla (hb run) yeni bir makine açılır, görev yapılır ve makine silinir; çıktı ve sonuç geçmişte kalır (hb schedules runs <ad>). En kısa aralık 1 saattir (komut işlerinde 15 dakika); süre sınırı en çok 60 dakika. Komut işleriyle birlikte organizasyon başına en fazla 5 iş; yeni organizasyonlarda ilk 7 gün kapalıdır. Her çalışma bakiye ve harcama bütçesi denetiminden geçer; üst üste 3 başarısız çalıştırma işi devre dışı bırakır. Ajan özelliği kapalıysa SCHEDULE_AGENT_DISABLED döner. Ajan işine bu sayfada yalnız adıyla (<ad>) ya da kimliğiyle (sch_…) ulaşılır: hb schedules run|runs|enable|disable|rm|trigger-token <ad>. Secret yalnız adıyla verilir; değer gönderilmez.',
    en: 'On every run a new machine is opened with the same rules as an agent run (hb run), the task is done and the machine is deleted; the output and result stay in the history (hb schedules runs <name>). The shortest interval is 1 hour (15 minutes for command jobs); the time limit is at most 60 minutes. At most 5 jobs per organization together with command jobs; closed during the first 7 days of a new organization. Every run goes through the balance and spend budget checks; 3 failed runs in a row disable the job. If the agent feature is off, SCHEDULE_AGENT_DISABLED is returned. An agent job is named by its name (<name>) or id (sch_…): hb schedules run|runs|enable|disable|rm|trigger-token <name>. A secret is given by name only; the value is never sent.',
  },
  maxPositionals: 1,
  options: {
    cron: {
      type: 'string',
      valueName: 'cron',
      description: {
        tr: `5 alanlı cron, İstanbul saati; en kısa aralık ${SCHEDULE_AGENT_MIN_INTERVAL_MINUTES} dakika (ör. "0 9 * * 1")`,
        en: `5-field cron in Istanbul time; shortest interval ${SCHEDULE_AGENT_MIN_INTERVAL_MINUTES} minutes (e.g. "0 9 * * 1")`,
      },
    },
    repo: {
      type: 'string',
      valueName: 'adres',
      description: { tr: 'Herkese açık repo adresi (https)', en: 'Public repository address (https)' },
    },
    task: {
      type: 'string',
      valueName: 'metin|@dosya',
      description: {
        tr: 'Ajanın her çalışmada yapacağı iş; @dosya ile dosyadan okunur',
        en: 'What the agent does on every run; @file reads it from a file',
      },
    },
    agent: {
      type: 'string',
      valueName: 'ajan',
      choices: AGENTS,
      description: { tr: `Ajan: ${AGENTS.join(', ')}`, en: `Agent: ${AGENTS.join(', ')}` },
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
    timeout: TIMEOUT_OPTION,
  },
  async run(ctx) {
    noRest(ctx);
    const name = nameValue(ctx, positional(ctx, 0, '<ad>', '<name>'));
    const cron = cronValue(ctx);
    if (cron === undefined) throw cliError('MISSING_ARGUMENT', { name: '--cron' });
    const repo = stringValue(ctx.args.values, 'repo');
    if (repo === undefined) throw cliError('MISSING_ARGUMENT', { name: '--repo' });
    const rawTask = stringValue(ctx.args.values, 'task');
    if (rawTask === undefined) throw cliError('MISSING_ARGUMENT', { name: '--task' });
    const agent = stringValue(ctx.args.values, 'agent');
    if (agent === undefined) throw cliError('MISSING_ARGUMENT', { name: '--agent' });
    const task = await readTask(rawTask);
    const branch = stringValue(ctx.args.values, 'branch');
    const size = stringValue(ctx.args.values, 'size');
    const secrets = listValue(ctx.args, 'secret');
    const timeoutMinutes = timeoutValue(ctx);
    const body: JsonObject = {
      kind: 'agent',
      name,
      cron,
      repoUrl: repo,
      task,
      agent,
      ...(branch === undefined ? {} : { branch }),
      ...(size === undefined ? {} : { size }),
      ...(secrets.length === 0 ? {} : { secrets: [...secrets] }),
      ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
    };
    const api = await ctx.services.api();
    const job = await api.post(apiPath`/schedules`, parseSchedule, { body });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Zamanlanmış ajan işi eklendi. Sonraki çalışma: ${when(job.nextRunAt, ctx.lang)}`
          : `Scheduled agent job added. Next run: ${when(job.nextRunAt, ctx.lang)}`,
      );
    }
    ctx.out.result(job.id, job.raw);
  },
};

/** `--yes` skips; on a terminal ask; otherwise CONFIRMATION_REQUIRED (exit 2) before anything is sent. */
async function confirmDelete(ctx: CommandContext, question: string): Promise<boolean> {
  if (booleanValue(ctx.args.values, 'yes')) return true;
  if (!ctx.interactive) throw cliError('CONFIRMATION_REQUIRED');
  return ctx.prompt.confirm(question, ctx.lang);
}

const removeCommand: CommandSpec = {
  name: 'rm',
  aliases: ['delete'],
  summary: {
    tr: 'Zamanlanmış işi siler (onay ister; --yes ile atlanır)',
    en: 'Delete a scheduled job (asks first; --yes skips)',
  },
  usage: 'schedules rm <iş> [--yes]',
  examples: ['hb schedules rm web/yedek', 'hb schedules rm sch_0123456789abcdef0123456789abcdef --yes'],
  maxPositionals: 1,
  options: {
    yes: { type: 'boolean', short: 'y', description: { tr: 'Onay sorma', en: 'Do not ask for confirmation' } },
  },
  async run(ctx) {
    noRest(ctx);
    const ref = positional(ctx, 0, '<iş>', '<job>');
    const id = await resolveJobId(ctx, ref);
    const question =
      ctx.lang === 'tr'
        ? `"${ref}" zamanlanmış işi silinsin mi? Çalıştırma geçmişi artık listelenmez.`
        : `Delete scheduled job "${ref}"? Its run history is no longer listed.`;
    if (!(await confirmDelete(ctx, question))) {
      ctx.out.info(ctx.lang === 'tr' ? 'Silme iptal edildi.' : 'Deletion cancelled.');
      return ExitCode.OK;
    }
    const api = await ctx.services.api();
    await api.delete(apiPath`/schedules/${id}`, () => undefined);
    ctx.out.result(ctx.lang === 'tr' ? `İş silindi: ${id}` : `Job deleted: ${id}`, { id, deleted: true });
    return ExitCode.OK;
  },
};

const runCommand: CommandSpec = {
  name: 'run',
  summary: {
    tr: 'İşi şimdi başlatır (devre dışı olsa da); sonucu runs ile izle',
    en: 'Start the job now (also when disabled); follow the result with runs',
  },
  usage: 'schedules run <iş>',
  examples: ['hb schedules run web/yedek'],
  notes: {
    tr: 'Önceki çalıştırma sürüyorsa yeni çalıştırma "atlandı" olarak kaydedilir.',
    en: 'If the previous run is still going, the new run is recorded as "skipped".',
  },
  maxPositionals: 1,
  async run(ctx) {
    noRest(ctx);
    const id = await resolveJobId(ctx, positional(ctx, 0, '<iş>', '<job>'));
    const api = await ctx.services.api();
    const run = await api.post(apiPath`/schedules/${id}/run`, parseScheduleRun);
    const status = labelOf(RUN_STATUS, run.status, ctx.lang);
    ctx.out.result(
      ctx.lang === 'tr'
        ? `Çalıştırma başlatıldı (${status}). Sonuç: hb schedules runs ${id}`
        : `Run started (${status}). Result: hb schedules runs ${id}`,
      run.raw,
    );
  },
};

const runsCommand: CommandSpec = {
  name: 'runs',
  aliases: ['history'],
  summary: {
    tr: 'İşin son 50 çalıştırmasını listeler (--output ile en sonuncunun çıktısı)',
    en: 'List the last 50 runs of a job (--output prints the latest run’s output)',
  },
  usage: 'schedules runs <iş> [--output]',
  examples: ['hb schedules runs web/yedek', 'hb schedules runs web/yedek --output'],
  notes: {
    tr: 'Çıktının son 4 KB’ı saklanır (stdout ve stderr birlikte); bilinen secret değerleri *** ile gizlenir.',
    en: 'The last 4 KB of the output is kept (stdout and stderr together); known secret values are replaced by ***.',
  },
  maxPositionals: 1,
  options: {
    output: {
      type: 'boolean',
      description: { tr: 'En son çalıştırmanın çıktısını yaz', en: 'Print the output of the latest run' },
    },
  },
  async run(ctx) {
    noRest(ctx);
    const id = await resolveJobId(ctx, positional(ctx, 0, '<iş>', '<job>'));
    const api = await ctx.services.api();
    const runs = await api.get(apiPath`/schedules/${id}/runs`, parseScheduleRuns);
    if (booleanValue(ctx.args.values, 'output') && !ctx.out.json) {
      const latest = runs[0];
      const tail = latest?.outputTail ?? '';
      ctx.out.raw('stdout', tail === '' || tail.endsWith('\n') ? tail : `${tail}\n`);
      return;
    }
    ctx.out.result(
      renderRuns(runs, ctx.lang),
      runs.map((r) => r.raw),
    );
  },
};

function toggleCommand(enabled: boolean): CommandSpec {
  const name = enabled ? 'enable' : 'disable';
  return {
    name,
    summary: enabled
      ? {
          tr: 'İşi etkinleştirir (başarısızlık sayacını ve devre dışı nedenini temizler)',
          en: 'Enable the job (clears the failure counter and the disable reason)',
        }
      : { tr: 'İşi devre dışı bırakır (silmeden durdurur)', en: 'Disable the job (stops it without deleting)' },
    usage: `schedules ${name} <iş>`,
    examples: [`hb schedules ${name} web/yedek`],
    maxPositionals: 1,
    async run(ctx) {
      noRest(ctx);
      const id = await resolveJobId(ctx, positional(ctx, 0, '<iş>', '<job>'));
      const api = await ctx.services.api();
      const job = await api.request('PATCH', apiPath`/schedules/${id}`, parseSchedule, { body: { enabled } });
      const text = enabled
        ? ctx.lang === 'tr'
          ? `İş etkinleştirildi: ${job.name}`
          : `Job enabled: ${job.name}`
        : ctx.lang === 'tr'
          ? `İş devre dışı bırakıldı: ${job.name}`
          : `Job disabled: ${job.name}`;
      ctx.out.result(text, job.raw);
    },
  };
}

const triggerTokenCommand: CommandSpec = {
  name: 'trigger-token',
  summary: {
    tr: 'İşin URL tetiği için token üretir ya da döndürür (token yalnız bir kez gösterilir)',
    en: 'Create or rotate the token of the job’s URL trigger (shown only once)',
  },
  usage: 'schedules trigger-token <iş>',
  examples: ['hb schedules trigger-token web/yedek', 'hb schedules trigger-token web/yedek --json'],
  notes: {
    tr: 'Dışarıdan tetiklemek için: POST <tetik adresi> ve "Authorization: Bearer <token>" (ya da gövdenin HMAC-SHA256 imzası). Yeni token eskisini hemen geçersiz kılar. Token yalnız stdout’a yazılır; adres stderr’e.',
    en: 'To trigger from outside: POST to the trigger address with "Authorization: Bearer <token>" (or an HMAC-SHA256 signature of the body). A new token invalidates the old one at once. The token is written to stdout only; the address goes to stderr.',
  },
  maxPositionals: 1,
  async run(ctx) {
    noRest(ctx);
    const id = await resolveJobId(ctx, positional(ctx, 0, '<iş>', '<job>'));
    const api = await ctx.services.api();
    const issued = await api.post(apiPath`/schedules/${id}/trigger-token`, parseTriggerToken);
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Tetik adresi: POST ${issued.triggerUrl}\nToken yalnız şimdi gösterilir; güvenli bir yere koy.`
          : `Trigger address: POST ${issued.triggerUrl}\nThe token is shown only now; store it somewhere safe.`,
      );
    }
    ctx.out.result(issued.token, issued.raw);
  },
};

export const SCHEDULES_SUBCOMMANDS: readonly CommandSpec[] = [
  listCommand,
  addCommand,
  addAgentCommand,
  removeCommand,
  runCommand,
  runsCommand,
  toggleCommand(true),
  toggleCommand(false),
  triggerTokenCommand,
];

export const schedulesCommand: CommandSpec = {
  name: 'schedules',
  aliases: ['schedule', 'cron'],
  summary: {
    tr: 'Zamanlanmış ve tetiklenen işler (ls, add, add-agent, rm, run, runs, enable, disable, trigger-token)',
    en: 'Scheduled and triggered jobs (ls, add, add-agent, rm, run, runs, enable, disable, trigger-token)',
  },
  usage: 'schedules <alt komut> <makine|iş> [seçenekler]',
  examples: [
    'hb schedules ls web',
    'hb schedules add web yedek --cron "0 3 * * *" -- "cd /workspace/app && npm run backup"',
    'hb schedules runs web/yedek',
    'hb schedules add-agent haftalik --cron "0 9 * * 1" --repo https://github.com/acme/web --task @task.md --agent claude-code',
  ],
  notes: {
    tr: 'Zamanlama İstanbul saatiyle okunur; en kısa aralık komut işlerinde 15 dakika, ajan işlerinde 1 saat. İş, kimliğiyle (sch_…) ya da <makine>/<iş adı> biçiminde anılır; ajan işi makineye bağlı olmadığından yalnız adıyla anılır. Ekleme, değiştirme ve silme için organizasyon sahibi ya da yönetici olmalısın.',
    en: 'The schedule is read in Istanbul time; the shortest interval is 15 minutes for command jobs and 1 hour for agent jobs. A job is named by its id (sch_…) or as <machine>/<job name>; an agent job is not tied to a machine and is named by its name alone. Adding, changing and deleting need the owner or admin role.',
  },
  subcommands: SCHEDULES_SUBCOMMANDS,
};

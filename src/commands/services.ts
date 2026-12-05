import { booleanValue, stringValue } from '../args/parse';
import { resolveMachine } from '../api/resolve-machine';
import {
  isValidServiceCommand,
  isValidServiceCwd,
  parseMachineService,
  parseMachineServices,
  parseServiceLogs,
  SERVICE_COMMAND_MAX_BYTES,
  SERVICE_LOG_TAIL_MAX,
  SERVICE_NAME_PATTERN,
  SERVICE_RESTART_POLICIES,
  type MachineService,
} from '../api/services';
import { cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { formatMinutes, renderTable } from '../format';
import { apiPath } from '../http/client';
import type { Lang, Localized } from '../i18n';
import type { JsonObject } from '../json';
import { buildCommand } from './exec';
import type { CommandContext, CommandSpec } from './types';

/**
 * `hb services` (ADR-arka-plan-servisleri §8): background services of a machine — named commands the machine keeps
 * running without a terminal (`/sandboxes/:id/services`). Listing needs the `machines:read` scope (the
 * command text is only shown to keys with `machines:exec`); add, edit, start, restart and logs need `machines:exec`;
 * stop and rm need `machines:manage`. A service does not keep the machine awake: when auto-pause pauses the machine, its services stop
 * and continue when it wakes up.
 */

const STATE_LABEL: Readonly<Record<string, Localized>> = {
  pending: { tr: 'bekliyor', en: 'pending' },
  starting: { tr: 'başlıyor', en: 'starting' },
  running: { tr: 'çalışıyor', en: 'running' },
  backoff: { tr: 'yeniden deneniyor', en: 'retrying' },
  crashloop: { tr: 'sürekli çöküyor', en: 'crash loop' },
  stopped: { tr: 'durduruldu', en: 'stopped' },
  failed: { tr: 'başarısız', en: 'failed' },
  unsupported: { tr: 'desteklenmiyor', en: 'unsupported' },
};

function stateLabel(state: string, lang: Lang): string {
  return STATE_LABEL[state]?.[lang] ?? state;
}

/** How long the service has been in its state ("12 dk"); "-" when unknown or pending. */
function sinceText(service: MachineService, lang: Lang, now: number): string {
  if (service.stateSince === null || service.state === 'pending') return '-';
  const at = Date.parse(service.stateSince);
  if (Number.isNaN(at)) return '-';
  return formatMinutes(Math.floor(Math.max(0, now - at) / 60_000), lang);
}

function lastExit(service: MachineService): string {
  if (service.lastExitSignal !== null) return service.lastExitSignal;
  return service.lastExitCode === null ? '-' : String(service.lastExitCode);
}

const COMMAND_COLUMN = 48;

function short(command: string): string {
  const line = command.replace(/\s+/g, ' ').trim();
  return line.length > COMMAND_COLUMN ? `${line.slice(0, COMMAND_COLUMN - 1)}…` : line;
}

export function renderServices(services: readonly MachineService[], lang: Lang, now: number = Date.now()): string {
  if (services.length === 0) {
    return lang === 'tr'
      ? 'Makinede servis yok. Eklemek için: hb services add <makine> <servis> -- <komut>'
      : 'The machine has no services. Add one: hb services add <machine> <service> -- <command>';
  }
  const table = renderTable(
    lang === 'tr'
      ? ['SERVİS', 'DURUM', 'SÜRE', 'YENİDEN BAŞLAMA', 'SON ÇIKIŞ', 'KOMUT']
      : ['SERVICE', 'STATE', 'SINCE', 'RESTARTS', 'LAST EXIT', 'COMMAND'],
    services.map((s) => [
      s.name,
      stateLabel(s.state, lang),
      sinceText(s, lang, now),
      String(s.restarts),
      lastExit(s),
      short(s.command),
    ]),
  );
  const errors = services
    .filter((s) => s.lastError !== null)
    .map((s) => `${s.name}: ${s.lastError ?? ''}`)
    .join('\n');
  return errors === '' ? table : `${table}\n\n${errors}`;
}

function machineArg(ctx: CommandContext): string {
  const ref = ctx.args.positionals[0];
  if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<makine>' : '<machine>' });
  return ref;
}

/** `<servis>` argument: the contract name pattern. */
function serviceArg(ctx: CommandContext): string {
  const name = ctx.args.positionals[1];
  if (name === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<servis>' : '<service>' });
  if (!SERVICE_NAME_PATTERN.test(name)) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: ctx.lang === 'tr' ? '<servis>' : '<service>',
      value: name,
      allowed: 'a-z, 0-9, - (1–32, starts with a-z)',
    });
  }
  return name;
}

function noRest(ctx: CommandContext): void {
  const extra = ctx.args.rest[0];
  if (extra !== undefined) throw cliError('UNEXPECTED_ARGUMENT', { argument: extra });
}

/** The command of add / edit: `--command <komut>` or everything after `--` (one argument = a shell line). */
function commandValue(ctx: CommandContext): string | undefined {
  const option = stringValue(ctx.args.values, 'command');
  const rest = ctx.args.rest;
  if (option !== undefined && rest.length > 0)
    throw cliError('CONFLICTING_OPTIONS', { first: '--command', second: '--' });
  const command = option ?? (rest.length > 0 ? buildCommand(rest) : undefined);
  if (command !== undefined && !isValidServiceCommand(command)) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: '--command',
      value: command.length > 40 ? `${command.slice(0, 39)}…` : command,
      allowed: ctx.lang === 'tr' ? `1–${SERVICE_COMMAND_MAX_BYTES} bayt` : `1–${SERVICE_COMMAND_MAX_BYTES} bytes`,
    });
  }
  return command;
}

function cwdValue(ctx: CommandContext): string | undefined {
  const cwd = stringValue(ctx.args.values, 'cwd');
  if (cwd !== undefined && !isValidServiceCwd(cwd)) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: '--cwd',
      value: cwd,
      allowed: ctx.lang === 'tr' ? 'mutlak yol, ".." yok' : 'absolute path, no ".."',
    });
  }
  return cwd;
}

const CWD_OPTION = {
  type: 'string',
  valueName: 'dizin',
  description: {
    tr: 'Çalışma dizini (mutlak yol; varsayılan /workspace)',
    en: 'Working directory (absolute path; default /workspace)',
  },
} as const;

const RESTART_OPTION = {
  type: 'string',
  valueName: 'always|on-failure',
  choices: SERVICE_RESTART_POLICIES,
  description: {
    tr: 'Yeniden başlatma: always (her çıkışta, varsayılan) | on-failure (yalnız hata ile çıkarsa)',
    en: 'Restart policy: always (on every exit, default) | on-failure (only after an error exit)',
  },
} as const;

const COMMAND_OPTION = {
  type: 'string',
  valueName: 'komut',
  description: {
    tr: 'Çalıştırılacak komut (bash -lc ile); "--" sonrasına da yazılabilir',
    en: 'Command to run (with bash -lc); can also follow "--"',
  },
} as const;

const SECRET_NOTE: Localized = {
  tr: 'Komut makine kullanıcısıyla bash -lc ile çalışır. Komuta secret yazma; /workspace içindeki bir dosyadan oku (ör. set -a; . /workspace/.env; set +a; opencode serve).',
  en: 'The command runs as the machine user with bash -lc. Do not put secrets in the command; read them from a file in /workspace (e.g. set -a; . /workspace/.env; set +a; opencode serve).',
};

async function listServices(ctx: CommandContext, machineId: string): Promise<MachineService[]> {
  const api = await ctx.services.api();
  return api.get(apiPath`/sandboxes/${machineId}/services`, parseMachineServices);
}

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: {
    tr: 'Makinenin arka plan servislerini ve durumlarını listeler',
    en: 'List the background services of a machine and their state',
  },
  usage: 'services ls <makine>',
  examples: ['hb services ls web', 'hb services ls web --json'],
  notes: {
    tr: 'Durumlar: bekliyor (makine çalışınca uygulanır), başlıyor, çalışıyor, yeniden deneniyor, sürekli çöküyor (5 dk bekler), durduruldu, başarısız, desteklenmiyor (makineyi yeniden oluştur).',
    en: 'States: pending (applied when the machine runs), starting, running, retrying, crash loop (waits 5 min), stopped, failed, unsupported (re-create the machine).',
  },
  maxPositionals: 1,
  async run(ctx) {
    noRest(ctx);
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, machineArg(ctx));
    const services = await listServices(ctx, machine.id);
    ctx.out.result(
      renderServices(services, ctx.lang),
      services.map((s) => s.raw),
    );
  },
};

const addCommand: CommandSpec = {
  name: 'add',
  aliases: ['create'],
  summary: {
    tr: 'Makineye arka plan servisi ekler (makine çalışınca başlar)',
    en: 'Add a background service to a machine (starts while the machine runs)',
  },
  usage: 'services add <makine> <servis> [--cwd <dizin>] [--restart always|on-failure] [--disabled] -- <komut>...',
  examples: [
    'hb services add web opencode -- opencode serve --hostname 0.0.0.0 --port 4096',
    'hb services add web dev --cwd /workspace/app -- "npm run dev -- --host 0.0.0.0"',
    'hb services add web worker --restart on-failure --disabled --command "python worker.py"',
  ],
  notes: SECRET_NOTE,
  maxPositionals: 2,
  options: {
    command: COMMAND_OPTION,
    cwd: CWD_OPTION,
    restart: RESTART_OPTION,
    disabled: {
      type: 'boolean',
      description: {
        tr: 'Tanımla ama başlatma (sonra: hb services start)',
        en: 'Define it but do not start it (later: hb services start)',
      },
    },
  },
  async run(ctx) {
    const ref = machineArg(ctx);
    const name = serviceArg(ctx);
    const command = commandValue(ctx);
    if (command === undefined)
      throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<komut>' : '<command>' });
    const cwd = cwdValue(ctx);
    const restart = stringValue(ctx.args.values, 'restart');
    const body: JsonObject = { name, command };
    if (cwd !== undefined) body.cwd = cwd;
    if (restart !== undefined) body.restart = restart;
    if (booleanValue(ctx.args.values, 'disabled')) body.enabled = false;
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const service = await api.post(apiPath`/sandboxes/${machine.id}/services`, parseMachineService, { body });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Servis eklendi; makine çalışırken birkaç saniye içinde başlar. Durum: hb services ls ${machine.name}`
          : `Service added; it starts within seconds while the machine runs. State: hb services ls ${machine.name}`,
      );
    }
    ctx.out.result(service.name, service.raw);
  },
};

const editCommand: CommandSpec = {
  name: 'edit',
  aliases: ['update'],
  summary: {
    tr: 'Servisin komutunu, çalışma dizinini veya yeniden başlatma kuralını değiştirir',
    en: 'Change the command, working directory or restart policy of a service',
  },
  usage: 'services edit <makine> <servis> [--command <komut>] [--cwd <dizin>] [--restart always|on-failure]',
  examples: [
    'hb services edit web opencode --command "opencode serve --hostname 0.0.0.0 --port 4097"',
    'hb services edit web dev --restart on-failure',
    'hb services edit web dev -- npm run dev',
  ],
  notes: {
    tr: 'Değişen servis yeni tanımla yeniden başlar. Ad değiştirilemez (silip yeniden ekle).',
    en: 'A changed service restarts with the new definition. The name cannot change (delete and add it again).',
  },
  maxPositionals: 2,
  options: { command: COMMAND_OPTION, cwd: CWD_OPTION, restart: RESTART_OPTION },
  async run(ctx) {
    const ref = machineArg(ctx);
    const name = serviceArg(ctx);
    const body: JsonObject = {};
    const command = commandValue(ctx);
    const cwd = cwdValue(ctx);
    const restart = stringValue(ctx.args.values, 'restart');
    if (command !== undefined) body.command = command;
    if (cwd !== undefined) body.cwd = cwd;
    if (restart !== undefined) body.restart = restart;
    if (Object.keys(body).length === 0) {
      throw cliError('MISSING_ARGUMENT', { name: '--command | --cwd | --restart' });
    }
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const service = await api.request(
      'PATCH',
      apiPath`/sandboxes/${machine.id}/services/${name}`,
      parseMachineService,
      {
        body,
      },
    );
    ctx.out.result(
      ctx.lang === 'tr' ? `Servis güncellendi: ${service.name}` : `Service updated: ${service.name}`,
      service.raw,
    );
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
    tr: 'Servisi durdurur ve siler (onay ister; --yes ile atlanır)',
    en: 'Stop and delete a service (asks first; --yes skips)',
  },
  usage: 'services rm <makine> <servis> [--yes]',
  examples: ['hb services rm web opencode', 'hb services rm web opencode --yes'],
  maxPositionals: 2,
  options: {
    yes: { type: 'boolean', short: 'y', description: { tr: 'Onay sorma', en: 'Do not ask for confirmation' } },
  },
  async run(ctx) {
    noRest(ctx);
    const ref = machineArg(ctx);
    const name = serviceArg(ctx);
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const question =
      ctx.lang === 'tr'
        ? `"${machine.name}" makinesindeki "${name}" servisi silinsin mi? Servis durdurulur ve tanımı kaldırılır.`
        : `Delete service "${name}" on machine "${machine.name}"? It is stopped and its definition removed.`;
    if (!(await confirmDelete(ctx, question))) {
      ctx.out.info(ctx.lang === 'tr' ? 'Silme iptal edildi.' : 'Deletion cancelled.');
      return ExitCode.OK;
    }
    await api.delete(apiPath`/sandboxes/${machine.id}/services/${name}`, () => undefined);
    ctx.out.result(ctx.lang === 'tr' ? `Servis silindi: ${name}` : `Service deleted: ${name}`, {
      name,
      deleted: true,
    });
    return ExitCode.OK;
  },
};

type Action = 'start' | 'stop' | 'restart';

const ACTION_DONE: Readonly<Record<Action, Localized>> = {
  start: { tr: 'Servis başlatıldı: {name}', en: 'Service started: {name}' },
  stop: { tr: 'Servis durduruldu: {name}', en: 'Service stopped: {name}' },
  restart: { tr: 'Servis yeniden başlatıldı: {name}', en: 'Service restarted: {name}' },
};

function actionCommand(action: Action, summary: Localized, notes?: Localized): CommandSpec {
  return {
    name: action,
    summary,
    usage: `services ${action} <makine> <servis>`,
    examples: [`hb services ${action} web opencode`],
    ...(notes === undefined ? {} : { notes }),
    maxPositionals: 2,
    async run(ctx) {
      noRest(ctx);
      const ref = machineArg(ctx);
      const name = serviceArg(ctx);
      const api = await ctx.services.api();
      const machine = await resolveMachine(api, ref);
      const service = await api.post(apiPath`/sandboxes/${machine.id}/services/${name}/${action}`, parseMachineService);
      ctx.out.result(ACTION_DONE[action][ctx.lang].replace('{name}', service.name), service.raw);
    },
  };
}

const startCommand = actionCommand('start', {
  tr: 'Durdurulmuş servisi başlatır',
  en: 'Start a stopped service',
});
const stopCommand = actionCommand('stop', {
  tr: 'Servisi durdurur, tanımını korur',
  en: 'Stop a service and keep its definition',
});
const restartCommand = actionCommand(
  'restart',
  { tr: 'Çalışan servisi hemen yeniden başlatır', en: 'Restart a running service now' },
  {
    tr: 'Makine çalışıyor olmalı. Durdurulmuş servis için SERVICE_DISABLED (çıkış 6) döner; önce: hb services start',
    en: 'The machine must be running. A stopped service answers SERVICE_DISABLED (exit 6); first: hb services start',
  },
);

const logsCommand: CommandSpec = {
  name: 'logs',
  aliases: ['log'],
  summary: {
    tr: 'Servisin son çıktısını yazar (stdout ve stderr)',
    en: 'Print the last output of a service (stdout and stderr)',
  },
  usage: 'services logs <makine> <servis> [--tail <bayt>]',
  examples: ['hb services logs web opencode', 'hb services logs web opencode --tail 4096'],
  notes: {
    tr: `Çıktı yalnız makinenin belleğinde tutulur (servis başına son 256 KiB) ve makine durunca silinir. --tail 1–${SERVICE_LOG_TAIL_MAX} bayt (varsayılan 65536). Makine çalışıyor olmalı.`,
    en: `Output is kept only in the machine's memory (last 256 KiB per service) and is cleared when the machine stops. --tail 1–${SERVICE_LOG_TAIL_MAX} bytes (default 65536). The machine must be running.`,
  },
  maxPositionals: 2,
  options: {
    tail: {
      type: 'string',
      valueName: 'bayt',
      description: {
        tr: `Son kaç bayt (1–${SERVICE_LOG_TAIL_MAX})`,
        en: `How many last bytes (1–${SERVICE_LOG_TAIL_MAX})`,
      },
    },
  },
  async run(ctx) {
    noRest(ctx);
    const ref = machineArg(ctx);
    const name = serviceArg(ctx);
    const tailRaw = stringValue(ctx.args.values, 'tail');
    if (
      tailRaw !== undefined &&
      (!/^\d{1,6}$/.test(tailRaw) || Number(tailRaw) < 1 || Number(tailRaw) > SERVICE_LOG_TAIL_MAX)
    ) {
      throw cliError('INVALID_OPTION_VALUE', {
        option: '--tail',
        value: tailRaw,
        allowed: `1–${SERVICE_LOG_TAIL_MAX}`,
      });
    }
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const logs = await api.get(apiPath`/sandboxes/${machine.id}/services/${name}/logs`, parseServiceLogs, {
      ...(tailRaw === undefined ? {} : { query: { tail: Number(tailRaw) } }),
    });
    if (ctx.out.json) {
      ctx.out.jsonValue(logs.raw);
      return;
    }
    if (logs.truncated) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? '(daha eski çıktı gösterilmiyor; tamamı için --tail artır)'
          : '(older output not shown; raise --tail for more)',
      );
    }
    // The service's own output: written as is (like hb exec), with a final newline so the prompt starts on its line.
    ctx.out.raw('stdout', logs.output.endsWith('\n') || logs.output === '' ? logs.output : `${logs.output}\n`);
  },
};

export const SERVICES_SUBCOMMANDS: readonly CommandSpec[] = [
  listCommand,
  addCommand,
  editCommand,
  removeCommand,
  startCommand,
  stopCommand,
  restartCommand,
  logsCommand,
];

export const servicesCommand: CommandSpec = {
  name: 'services',
  aliases: ['service', 'svc'],
  summary: {
    tr: 'Arka plan servisleri (ls, add, edit, rm, start, stop, restart, logs)',
    en: 'Background services (ls, add, edit, rm, start, stop, restart, logs)',
  },
  usage: 'services <alt komut> <makine> [servis] [seçenekler]',
  examples: [
    'hb services ls web',
    'hb services add web opencode -- opencode serve --hostname 0.0.0.0 --port 4096',
    'hb services logs web opencode',
  ],
  notes: {
    tr: 'Servis makineyi uyanık tutmaz: makine otomatik duraklarsa servisler de durur, makine uyanınca devam eder. Servise dışarıdan erişmek için: hb ports expose <makine> <port>',
    en: 'A service does not keep the machine awake: if the machine pauses automatically its services stop and continue when it wakes up. To reach a service from outside: hb ports expose <machine> <port>',
  },
  subcommands: SERVICES_SUBCOMMANDS,
};

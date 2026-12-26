import { randomInt } from 'node:crypto';
import { booleanValue, listValue, stringValue } from '../args/parse';
import {
  MACHINE_NAME_PATTERN,
  MACHINE_SIZES,
  parseMachine,
  parseQuota,
  type Machine,
  type Quota,
} from '../api/machines';
import { DISK_NAME_PATTERN, DISK_REF_PATTERN, DISK_SIZES, responseWarnings } from '../api/disks';
import { resolveMachine } from '../api/resolve-machine';
import { FANOUT_MAX_COUNT, fanoutSnapshot, resolveSnapshot, SNAPSHOT_ID_PATTERN } from '../api/snapshots';
import { CliError, cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { apiPath, type ApiClient } from '../http/client';
import { localize, type Lang, type Localized } from '../i18n';
import { isRecord, type JsonObject } from '../json';
import {
  formatDateTime,
  formatMib,
  formatMinutes,
  pausedReasonLabel,
  statusReasonLabel,
  renderFields,
  renderTable,
  statusLabel,
} from '../format';
import { formatKurus } from './credits';
import { TOOL_OPTION, toolIds } from './tools';
import type { CommandContext, CommandSpec } from './types';

const STATUS_FILTERS = ['creating', 'running', 'paused', 'stopped', 'error'] as const;
const MAX_PAGES = 50;

function requireMachineArg(ctx: CommandContext): string {
  const ref = ctx.args.positionals[0];
  if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<ad>' : '<name>' });
  return ref;
}

async function listAll(
  api: ApiClient,
  status: string | undefined,
): Promise<{ machines: Machine[]; quota: Quota | null }> {
  const machines: Machine[] = [];
  let quota: Quota | null = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await api.requestPage('/sandboxes', parseMachine, { query: { page, limit: 100, status } });
    machines.push(...result.data);
    if (page === 1 && result.extra.quota !== undefined) {
      try {
        quota = parseQuota(result.extra.quota);
      } catch (error) {
        throw cliError('UNEXPECTED_RESPONSE', { status: 200 }, { cause: error });
      }
    }
    if (page >= result.pagination.totalPages) break;
  }
  return { machines, quota };
}

function sizeText(machine: Machine): string {
  return machine.size ?? '-';
}

function quotaLine(quota: Quota, lang: Lang): string {
  return lang === 'tr' ? `Kota: ${quota.used}/${quota.limit} makine` : `Quota: ${quota.used}/${quota.limit} machines`;
}

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: { tr: 'Makineleri listeler (kota ile)', en: 'List machines (with quota)' },
  usage: 'machines ls [--status <durum>]',
  examples: ['hb machines ls', 'hb ls --status running', 'hb machines ls --json'],
  maxPositionals: 0,
  options: {
    status: {
      type: 'string',
      valueName: STATUS_FILTERS.join('|'),
      choices: STATUS_FILTERS,
      description: { tr: 'Yalnız bu durumdaki makineler', en: 'Only machines in this state' },
    },
  },
  async run(ctx) {
    const api = await ctx.services.api();
    const { machines, quota } = await listAll(api, stringValue(ctx.args.values, 'status'));
    const json: JsonObject = {
      machines: machines.map((m) => m.raw),
      quota: quota === null ? null : { used: quota.used, limit: quota.limit },
    };
    const { lang } = ctx;
    let human: string;
    if (machines.length === 0) {
      human =
        lang === 'tr'
          ? 'Henüz makinen yok. Oluşturmak için: hb machines create'
          : 'You have no machines yet. Create one: hb machines create';
    } else {
      const headers = lang === 'tr' ? ['AD', 'DURUM', 'BOYUT', 'OLUŞTURULMA'] : ['NAME', 'STATUS', 'SIZE', 'CREATED'];
      human = renderTable(
        headers,
        machines.map((m) => [m.name, statusLabel(m.status, lang), sizeText(m), formatDateTime(m.createdAt, lang)]),
      );
    }
    if (quota !== null) human += `\n${quotaLine(quota, lang)}`;
    ctx.out.result(human, json);
  },
};

const IDLE_TIMEOUT_OPTION = {
  type: 'string',
  valueName: 'dakika',
  description: {
    tr: 'Boşta kalınca kaç dakika sonra duraklatılsın (5 ile paketin süresi arası; beta paketi: en fazla 15)',
    en: 'Idle minutes before auto-pause (5 up to the package value; beta package: at most 15)',
  },
} as const;

const NO_AUTO_PAUSE_OPTION = {
  type: 'boolean',
  description: {
    tr: 'Boşta kalınca otomatik duraklatma (paketin izin vermesi gerekir; beta paketinde kapatılamaz)',
    en: 'Do not auto-pause when idle (the package must allow it; not on the beta package)',
  },
} as const;

/** `--idle-timeout <minutes>`: a whole number 1..1440 (the API checks the plan bounds). */
function idleTimeoutValue(ctx: CommandContext): number | undefined {
  const raw = stringValue(ctx.args.values, 'idle-timeout');
  if (raw === undefined) return undefined;
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > 1440) {
    throw cliError('INVALID_OPTION_VALUE', { option: '--idle-timeout', value: raw, allowed: '1–1440' });
  }
  return Number(raw);
}

/** Default name for `create` without a name: `hb-<word>-NN` (like the landing demo `hb-ajan-01`). */
const NAME_WORDS = ['ajan', 'bulut', 'deniz', 'nehir', 'orman', 'kuzey', 'yildiz', 'ruzgar', 'kaya', 'gunes'] as const;
const NAME_ATTEMPTS = 5;

export function generateMachineName(pick: (max: number) => number = randomInt): string {
  const word = NAME_WORDS[pick(NAME_WORDS.length)] ?? 'ajan';
  return `hb-${word}-${String(pick(99) + 1).padStart(2, '0')}`;
}

interface FanoutOptions {
  count: number;
  prefix: string | undefined;
  partial: boolean;
}

const FANOUT_PREFIX_PATTERN = /^[a-z0-9][a-z0-9-]{0,34}$/;

/** `--count` / `--prefix` / `--partial` of `machines create`; null when no fan-out was asked for. */
function fanoutOptions(ctx: CommandContext, snapshot: string | undefined, given: string | undefined): FanoutOptions | null {
  const rawCount = stringValue(ctx.args.values, 'count');
  const prefix = stringValue(ctx.args.values, 'prefix');
  const partial = booleanValue(ctx.args.values, 'partial');
  if (rawCount === undefined) {
    if (prefix !== undefined) throw cliError('MISSING_ARGUMENT', { name: '--count' });
    if (partial) throw cliError('MISSING_ARGUMENT', { name: '--count' });
    return null;
  }
  if (snapshot === undefined) throw cliError('MISSING_ARGUMENT', { name: '--from-snapshot' });
  if (!/^\d{1,2}$/.test(rawCount) || Number(rawCount) < 1 || Number(rawCount) > FANOUT_MAX_COUNT) {
    throw cliError('INVALID_OPTION_VALUE', { option: '--count', value: rawCount, allowed: `1–${FANOUT_MAX_COUNT}` });
  }
  if (given !== undefined) {
    throw cliError('CONFLICTING_OPTIONS', { first: ctx.lang === 'tr' ? '<ad>' : '<name>', second: '--count' });
  }
  if (stringValue(ctx.args.values, 'idle-timeout') !== undefined) {
    throw cliError('CONFLICTING_OPTIONS', { first: '--idle-timeout', second: '--count' });
  }
  if (booleanValue(ctx.args.values, 'no-auto-pause')) {
    throw cliError('CONFLICTING_OPTIONS', { first: '--no-auto-pause', second: '--count' });
  }
  if (prefix !== undefined && !FANOUT_PREFIX_PATTERN.test(prefix)) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: '--prefix',
      value: prefix,
      allowed: ctx.lang === 'tr' ? 'küçük harf, rakam, "-" (en çok 35 karakter)' : 'lowercase letters, digits, "-" (at most 35 characters)',
    });
  }
  return { count: Number(rawCount), prefix, partial };
}

/**
 * `machines create --from-snapshot <s> --count N`: one request opens the machines. All-or-nothing unless `--partial`;
 * machine names go to stdout (one per line), the cost estimate and the failures to stderr. A partial result exits 6.
 */
async function runFanout(
  ctx: CommandContext,
  api: ApiClient,
  snapshotId: string,
  fan: FanoutOptions,
  size: string | undefined,
): Promise<void> {
  const result = await fanoutSnapshot(api, snapshotId, {
    count: fan.count,
    ...(fan.prefix === undefined ? {} : { namePrefix: fan.prefix }),
    ...(size === undefined ? {} : { size }),
    allOrNothing: !fan.partial,
  });
  const names = result.created.map((machine) => machine.name);
  if (!ctx.out.json) {
    ctx.out.info(
      ctx.lang === 'tr'
        ? `${result.requested} makineden ${names.length} tanesi açıldı.`
        : `${names.length} of ${result.requested} machines opened.`,
    );
    if (result.hourlyKurusEach !== null && names.length > 0) {
      const total = formatKurus(result.hourlyKurusEach * names.length);
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Tahmini maliyet: saatte yaklaşık ${total} (${names.length} makine × ${formatKurus(result.hourlyKurusEach)}).`
          : `Estimated cost: about ${total} per hour (${names.length} machines × ${formatKurus(result.hourlyKurusEach)}).`,
      );
    }
  }
  ctx.out.result(names.join('\n'), result.raw);
  if (result.failed.length > 0) {
    const failed = result.failed.map((item) => `${item.name} (${item.code})`).join(', ');
    throw cliError(
      'FANOUT_PARTIAL',
      { created: names.length, requested: result.requested, failed },
      { details: { failed: result.failed.map((item) => ({ index: item.index, name: item.name, code: item.code })) } },
    );
  }
}

const createCommand: CommandSpec = {
  name: 'create',
  aliases: ['new'],
  summary: { tr: 'Yeni makine oluşturur; adı stdout’a yazar', en: 'Create a machine; prints its name on stdout' },
  usage:
    'machines create [ad] [--size small|medium|large] [--template <kod>] [--from-snapshot <id|ad> [--count <n> [--prefix <ön ek>] [--partial]]] [--disk <id|ad> | --new-disk <ad> [--disk-size 20|50|100]] [--idle-timeout <dakika>] [--no-auto-pause] [--tool <araç>]...',
  examples: [
    'hb machines create',
    'hb create web --size medium',
    'hb create web --tool claude-code --tool node',
    'hb create web --disk proje-a',
    'hb create web --new-disk proje-b --disk-size 50',
    'hb create web2 --from-snapshot web-ilk',
    'hb create --from-snapshot web-ilk --count 3 --prefix deney',
    'hb create --from-snapshot web-ilk --count 5 --partial',
    'NAME=$(hb create) && hb status "$NAME"',
  ],
  notes: {
    tr: 'Disk seçmezsen makine geçici diskle açılır: makine silinince /workspace’teki veri de gider. Kalıcı veri için --disk ile mevcut diskini (hb disk ls) ya da --new-disk ile yeni bir disk seç; disk makine silinince kalır ve ücretlenmeye devam eder. --count ile aynı snapshot’tan 1–10 makine birden açılır (ad: <ön ek>-1, <ön ek>-2 …; ön ek verilmezse snapshot adı). Makine sınırı, bakiye ve harcama sınırı önceden denetlenir: hepsi sığmıyorsa hiçbiri açılmaz ve istenen / açılabilen sayı yazılır. --partial ile sığan kadarı açılır; açılamayanlar listelenir ve çıkış kodu 6 olur. Saatlik tahmini maliyet yazılır.',
    en: 'Without a disk the machine gets a temporary disk: the data in /workspace goes with the machine. For data that stays, choose one of your disks with --disk (hb disk ls) or a new one with --new-disk; the disk stays after the machine is deleted and is billed while it exists. --count opens 1–10 machines from the same snapshot at once (names: <prefix>-1, <prefix>-2 …; the snapshot name when no prefix is given). The machine limit, the balance and the spend budget are checked first: if not all fit, none opens and the requested / available count is printed. --partial opens as many as fit; the rest are listed and the exit code is 6. The estimated hourly cost is printed.',
  },
  maxPositionals: 1,
  options: {
    size: {
      type: 'string',
      valueName: MACHINE_SIZES.join('|'),
      choices: MACHINE_SIZES,
      description: {
        tr: 'Boyut: small 2 vCPU/2 GiB (varsayılan), medium 2/4, large 4/8. Masaüstü şablonu en az medium ister (varsayılanı medium). Paketin vCPU/RAM sınırını aşan boyut reddedilir (beta paketi: small ve medium, en fazla 2 vCPU / 4 GiB; large yok)',
        en: 'Size: small 2 vCPU/2 GiB (default), medium 2/4, large 4/8. The desktop template needs at least medium (its default is medium). A size above the package vCPU/RAM limit is refused (beta package: small and medium, at most 2 vCPU / 4 GiB; no large)',
      },
    },
    template: {
      type: 'string',
      valueName: 'kod',
      description: { tr: 'Şablon kodu (ör. standard)', en: 'Template code (e.g. standard)' },
    },
    'from-snapshot': {
      type: 'string',
      valueName: 'id|ad',
      description: {
        tr: 'Snapshot’tan oluştur (id ya da ad; hb snapshots ls). Snapshot’ın araçları gelir, --tool ile birlikte kullanılamaz',
        en: 'Create from a snapshot (id or name; hb snapshots ls). The snapshot brings its tools; cannot be used with --tool',
      },
    },
    snapshot: {
      type: 'string',
      valueName: 'snp_…',
      hidden: true,
      description: { tr: '--from-snapshot için eski ad (yalnız id)', en: 'Older name of --from-snapshot (id only)' },
    },
    count: {
      type: 'string',
      valueName: 'n',
      description: {
        tr: `--from-snapshot ile birlikte: aynı snapshot’tan kaç makine açılsın (1–${FANOUT_MAX_COUNT})`,
        en: `With --from-snapshot: how many machines to open from the snapshot (1–${FANOUT_MAX_COUNT})`,
      },
    },
    prefix: {
      type: 'string',
      valueName: 'ön ek',
      description: {
        tr: '--count ile: makine adı ön eki (<ön ek>-1 …); verilmezse snapshot adı',
        en: 'With --count: machine name prefix (<prefix>-1 …); the snapshot name when omitted',
      },
    },
    partial: {
      type: 'boolean',
      description: {
        tr: '--count ile: hepsi sığmıyorsa sığan kadarını aç (varsayılan: hiçbirini açma)',
        en: 'With --count: if not all fit, open as many as fit (default: open none)',
      },
    },
    disk: {
      type: 'string',
      valueName: 'id|ad',
      description: {
        tr: 'Kalıcı diskini tak (ad ya da vol_… kimliği; hb disk ls). Disk boşta olmalı ve senin olmalı',
        en: 'Attach your persistent disk (name or vol_… id; hb disk ls). The disk must be idle and yours',
      },
    },
    'new-disk': {
      type: 'string',
      valueName: 'ad',
      description: {
        tr: 'Makineyle birlikte bu adda yeni bir kalıcı disk oluştur ve tak (makine silinince disk kalır)',
        en: 'Create a new persistent disk with this name and attach it (the disk stays when the machine is deleted)',
      },
    },
    'disk-size': {
      type: 'string',
      valueName: DISK_SIZES.join('|'),
      choices: DISK_SIZES,
      description: {
        tr: '--new-disk ile: yeni diskin boyutu, GB (varsayılan 20; paket en büyük boyutu belirler)',
        en: 'With --new-disk: size of the new disk in GB (default 20; the package decides the largest size)',
      },
    },
    'idle-timeout': IDLE_TIMEOUT_OPTION,
    'no-auto-pause': NO_AUTO_PAUSE_OPTION,
    tool: TOOL_OPTION,
  },
  async run(ctx) {
    const given = ctx.args.positionals[0];
    if (given !== undefined && !MACHINE_NAME_PATTERN.test(given)) {
      throw cliError('INVALID_MACHINE_NAME', { name: given });
    }
    const template = stringValue(ctx.args.values, 'template');
    const fromSnapshot = stringValue(ctx.args.values, 'from-snapshot');
    const legacySnapshot = stringValue(ctx.args.values, 'snapshot');
    if (fromSnapshot !== undefined && legacySnapshot !== undefined) {
      throw cliError('CONFLICTING_OPTIONS', { first: '--from-snapshot', second: '--snapshot' });
    }
    const snapshot = fromSnapshot ?? legacySnapshot;
    if (template !== undefined && snapshot !== undefined) {
      throw cliError('CONFLICTING_OPTIONS', {
        first: '--template',
        second: fromSnapshot === undefined ? '--snapshot' : '--from-snapshot',
      });
    }
    const tools = toolIds(listValue(ctx.args, 'tool'));
    // A snapshot brings its own tools (API: 400 TOOLS_WITH_SNAPSHOT); refuse before any request.
    if (tools.length > 0 && snapshot !== undefined) {
      throw cliError('CONFLICTING_OPTIONS', {
        first: '--tool',
        second: fromSnapshot === undefined ? '--snapshot' : '--from-snapshot',
      });
    }
    const snapshotOption =
      snapshot === undefined ? undefined : fromSnapshot === undefined ? '--snapshot' : '--from-snapshot';
    const disk = diskFields(ctx, snapshotOption);
    const size = stringValue(ctx.args.values, 'size');
    const base: JsonObject = { ...disk };
    if (size !== undefined) base.size = size;
    if (template !== undefined) base.templateCode = template;
    const idleTimeout = idleTimeoutValue(ctx);
    if (idleTimeout !== undefined) base.idleTimeoutMinutes = idleTimeout;
    if (booleanValue(ctx.args.values, 'no-auto-pause')) base.autoPause = false;
    if (tools.length > 0) base.tools = tools;

    const api = await ctx.services.api();
    if (snapshot !== undefined) {
      // The API takes an id; a name is resolved here (and must exist before a machine is created).
      base.snapshotId = SNAPSHOT_ID_PATTERN.test(snapshot) ? snapshot : (await resolveSnapshot(api, snapshot)).id;
    }
    const fan = fanoutOptions(ctx, snapshot, given);
    if (fan !== null) return runFanout(ctx, api, base.snapshotId as string, fan, size);
    let machine: Machine | undefined;
    let warnings: string[] = [];
    for (let attempt = 0; machine === undefined; attempt += 1) {
      const name = given ?? generateMachineName();
      try {
        // send(): the success envelope's meta.warnings (EPHEMERAL_WORKSPACE) is needed besides the machine.
        const response = await api.send('POST', '/sandboxes', { body: { ...base, name } });
        machine = parseCreated(response.body, response.status);
        warnings = responseWarnings(response.body);
      } catch (error) {
        // A generated name may collide with an existing machine: pick another one.
        const retry = given === undefined && error instanceof CliError && error.code === 'NAME_TAKEN';
        if (!retry || attempt + 1 >= NAME_ATTEMPTS) throw error;
      }
    }
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Makine oluşturuldu: ${machine.name} (${statusLabel(machine.status, 'tr')})`
          : `Machine created: ${machine.name} (${statusLabel(machine.status, 'en')})`,
      );
      if (machine.disk !== null) {
        ctx.out.info(`Disk: ${machine.disk.name} (${formatMib(machine.disk.sizeMib)}, /workspace)`);
      }
    }
    // stderr in both modes (stdout stays one document with --json, where meta.warnings carries the same code).
    for (const warning of warnings) {
      const text = RESPONSE_WARNING_TEXT[warning];
      if (text !== undefined) ctx.out.warn(text[ctx.lang]);
    }
    if (!ctx.out.json && tools.length > 0) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Araçlar arka planda kuruluyor; makineyi şimdi kullanabilirsin. Durum: hb tools ls ${machine.name}`
          : `Tools are installing in the background; you can use the machine now. State: hb tools ls ${machine.name}`,
      );
    }
    ctx.out.result(machine.name, warnings.length === 0 ? machine.raw : { ...machine.raw, meta: { warnings } });
  },
};

/** `meta.warnings` codes of a machine create the CLI explains (ADR-diskler §3); unknown codes stay in --json only. */
const RESPONSE_WARNING_TEXT: Readonly<Record<string, Localized>> = {
  EPHEMERAL_WORKSPACE: {
    tr: 'geçici disk: makine silinince /workspace’teki veri gider. Kalıcı veri için --disk <ad> ya da --new-disk <ad> kullan (hb disk ls).',
    en: 'temporary disk: the data in /workspace goes when the machine is deleted. For data that stays use --disk <name> or --new-disk <name> (hb disk ls).',
  },
};

function parseCreated(body: unknown, status: number): Machine {
  const data = isRecord(body) && 'data' in body ? body.data : body;
  try {
    return parseMachine(data);
  } catch (error) {
    throw cliError('UNEXPECTED_RESPONSE', { status }, { cause: error });
  }
}

/**
 * `--disk` / `--new-disk` / `--disk-size` of `machines create` → `diskId` / `newDisk` (ADR-diskler §3). The API takes
 * a disk name as `diskId` too, so nothing is resolved here. A snapshot boots with its own disk (API DISK_WITH_SNAPSHOT).
 */
function diskFields(ctx: CommandContext, snapshotOption: string | undefined): JsonObject {
  const disk = stringValue(ctx.args.values, 'disk');
  const newDisk = stringValue(ctx.args.values, 'new-disk');
  const diskSize = stringValue(ctx.args.values, 'disk-size');
  if (disk !== undefined && newDisk !== undefined) {
    throw cliError('CONFLICTING_OPTIONS', { first: '--disk', second: '--new-disk' });
  }
  if (diskSize !== undefined && newDisk === undefined) throw cliError('MISSING_ARGUMENT', { name: '--new-disk' });
  const chosen = disk !== undefined ? '--disk' : newDisk !== undefined ? '--new-disk' : undefined;
  if (chosen !== undefined && snapshotOption !== undefined) {
    throw cliError('CONFLICTING_OPTIONS', { first: chosen, second: snapshotOption });
  }
  if (disk !== undefined) {
    if (!DISK_REF_PATTERN.test(disk)) throw cliError('INVALID_DISK_NAME', { name: disk });
    return { diskId: disk };
  }
  if (newDisk !== undefined) {
    if (!DISK_NAME_PATTERN.test(newDisk)) throw cliError('INVALID_DISK_NAME', { name: newDisk });
    return { newDisk: { name: newDisk, sizeGib: Number(diskSize ?? '20') } };
  }
  return {};
}

/**
 * Gate for irreversible actions (rm, stop --hard): `--yes` skips; on a terminal ask (e/H); otherwise
 * CONFIRMATION_REQUIRED (exit 2) before anything is sent. Returns false when the user said no.
 */
async function confirmIrreversible(ctx: CommandContext, question: string): Promise<boolean> {
  if (booleanValue(ctx.args.values, 'yes')) return true;
  if (!ctx.interactive) throw cliError('CONFIRMATION_REQUIRED');
  return ctx.prompt.confirm(question, ctx.lang);
}

const YES_OPTION = {
  type: 'boolean',
  short: 'y',
  description: { tr: 'Onay sorma', en: 'Do not ask for confirmation' },
} as const;

type Transition = 'pause' | 'resume' | 'stop';

function transitionPath(transition: Transition, id: string): string {
  if (transition === 'pause') return apiPath`/sandboxes/${id}/pause`;
  if (transition === 'resume') return apiPath`/sandboxes/${id}/resume`;
  return apiPath`/sandboxes/${id}/stop`;
}

const ALREADY: Readonly<Record<Transition, { status: string; text: Localized }>> = {
  pause: {
    status: 'paused',
    text: { tr: 'Makine zaten duraklatılmış: {name}', en: 'The machine is already paused: {name}' },
  },
  resume: {
    status: 'running',
    text: { tr: 'Makine zaten çalışıyor: {name}', en: 'The machine is already running: {name}' },
  },
  stop: {
    status: 'stopped',
    text: { tr: 'Makine zaten durdurulmuş: {name}', en: 'The machine is already stopped: {name}' },
  },
};

const RESUME_STOPPED: Localized = {
  tr: 'Durdurulmuş makine yeniden başlatılamaz: {name}. Yeni makine oluştur: hb create',
  en: 'A stopped machine cannot be started again: {name}. Create a new one: hb create',
};

const NOT_ALLOWED: Localized = {
  tr: 'Makine bu işlem için uygun durumda değil: {name} (durum: {status})',
  en: 'The machine is not in a state that allows this: {name} (status: {status})',
};

const DONE: Readonly<Record<Transition, Localized>> = {
  pause: { tr: 'Makine duraklatıldı: {name}', en: 'Machine paused: {name}' },
  resume: { tr: 'Makine devam ettirildi: {name}', en: 'Machine resumed: {name}' },
  stop: { tr: 'Makine durduruldu: {name}', en: 'Machine stopped: {name}' },
};

/** 409 INVALID_STATE gets a message that names the machine and its known state , exit 6. */
function stateError(error: CliError, transition: Transition, machine: Machine, lang: Lang): CliError {
  const already = ALREADY[transition];
  const message =
    machine.status === already.status
      ? localize(already.text, { name: machine.name })
      : transition === 'resume' && machine.status === 'stopped'
        ? localize(RESUME_STOPPED, { name: machine.name })
        : localize(NOT_ALLOWED, { name: machine.name, status: statusLabel(machine.status, lang) });
  return new CliError({
    code: error.code,
    exitCode: ExitCode.INVALID_STATE,
    message,
    details: { ...(error.details ?? {}), machine: machine.name, status: machine.status },
    httpStatus: error.httpStatus,
  });
}

async function runTransition(ctx: CommandContext, transition: Transition): Promise<void> {
  const ref = requireMachineArg(ctx);
  const api = await ctx.services.api();
  const machine = await resolveMachine(api, ref);
  if (transition === 'stop') {
    const question =
      ctx.lang === 'tr'
        ? `"${machine.name}" makinesi tamamen durdurulsun mu? Durdurulan makine yeniden başlatılamaz, yalnız silinebilir.`
        : `Stop machine "${machine.name}" for good? A stopped machine cannot be started again, only deleted.`;
    if (!(await confirmIrreversible(ctx, question))) {
      ctx.out.info(ctx.lang === 'tr' ? 'Durdurma iptal edildi.' : 'Stop cancelled.');
      return;
    }
  }
  let updated: Machine;
  try {
    updated = await api.post(transitionPath(transition, machine.id), parseMachine);
  } catch (error) {
    if (error instanceof CliError && error.code === 'INVALID_STATE')
      throw stateError(error, transition, machine, ctx.lang);
    throw error;
  }
  ctx.out.result(localize(DONE[transition], { name: updated.name })[ctx.lang], updated.raw);
}

const pauseCommand: CommandSpec = {
  name: 'pause',
  aliases: ['stop'],
  summary: {
    tr: 'Makineyi duraklatır (resume ile devam eder); --hard kalıcı olarak durdurur',
    en: 'Pause a machine (continue with resume); --hard stops it for good',
  },
  usage: 'machines pause <ad> [--hard [--yes]]',
  examples: ['hb machines pause web', 'hb stop web', 'hb stop web --hard --yes'],
  maxPositionals: 1,
  options: {
    hard: {
      type: 'boolean',
      description: {
        tr: 'Kalıcı durdur: makine yeniden başlatılamaz, yalnız silinebilir (onay ister)',
        en: 'Stop for good: the machine cannot be started again, only deleted (asks first)',
      },
    },
    yes: {
      ...YES_OPTION,
      description: { tr: '--hard için onay sorma', en: 'Do not ask for confirmation with --hard' },
    },
  },
  run: (ctx) => runTransition(ctx, booleanValue(ctx.args.values, 'hard') ? 'stop' : 'pause'),
};

const resumeCommand: CommandSpec = {
  name: 'resume',
  aliases: ['start'],
  summary: {
    tr: 'Duraklatılmış (paused) makineyi devam ettirir; durdurulmuş makine başlatılamaz',
    en: 'Resume a paused machine; a stopped machine cannot be started',
  },
  usage: 'machines resume <ad>',
  examples: ['hb machines resume web', 'hb start web'],
  maxPositionals: 1,
  run: (ctx) => runTransition(ctx, 'resume'),
};

const removeCommand: CommandSpec = {
  name: 'rm',
  aliases: ['delete'],
  summary: { tr: 'Makineyi siler (onay ister; --yes ile atlanır)', en: 'Delete a machine (asks first; --yes skips)' },
  usage: 'machines rm <ad> [--yes]',
  examples: ['hb machines rm web', 'hb rm web --yes'],
  maxPositionals: 1,
  options: { yes: YES_OPTION },
  async run(ctx) {
    const ref = requireMachineArg(ctx);
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const question =
      ctx.lang === 'tr'
        ? `"${machine.name}" makinesi silinsin mi? Bu işlem geri alınamaz.`
        : `Delete machine "${machine.name}"? This cannot be undone.`;
    if (!(await confirmIrreversible(ctx, question))) {
      ctx.out.info(ctx.lang === 'tr' ? 'Silme iptal edildi.' : 'Deletion cancelled.');
      return ExitCode.OK;
    }
    const deleted = await api.post(apiPath`/sandboxes/${machine.id}/destroy`, parseMachine);
    ctx.out.result(
      ctx.lang === 'tr' ? `Makine silindi: ${deleted.name}` : `Machine deleted: ${deleted.name}`,
      deleted.raw,
    );
    return ExitCode.OK;
  },
};

export interface IdleInfo {
  readonly idleMinutes: number | null;
  readonly autoPauseInMinutes: number | null;
}

/** Idle time since lastActiveAt and the minutes left until auto-pause (running + autoPause only). */
export function idleInfo(machine: Machine, now: number): IdleInfo {
  const last = machine.lastActiveAt === null ? Number.NaN : Date.parse(machine.lastActiveAt);
  const idleMinutes = Number.isNaN(last) ? null : Math.max(0, Math.floor((now - last) / 60_000));
  const autoPauseInMinutes =
    machine.status === 'running' && machine.autoPause && machine.idleTimeoutMinutes !== null && idleMinutes !== null
      ? Math.max(0, machine.idleTimeoutMinutes - idleMinutes)
      : null;
  return { idleMinutes, autoPauseInMinutes };
}

function resourcesText(machine: Machine, lang: Lang): string {
  const tr = lang === 'tr';
  const parts = [machine.size ?? '-'];
  if (machine.vcpuCount !== null) parts.push(`${machine.vcpuCount} vCPU`);
  if (machine.memoryMib !== null) parts.push(`${formatMib(machine.memoryMib)} RAM`);
  // The persistent /workspace size is what users care about; `diskMib` is the preset's free temporary machine disk.
  // ADR-diskler §3: a newer API names the disk (`disk`); the workspace* fields carry the same sizes.
  const sizeMib = machine.disk?.sizeMib ?? machine.workspaceSizeMib;
  if ((machine.workspace === 'persistent' || machine.disk !== null) && sizeMib !== null) {
    const named = machine.disk === null ? '' : `${machine.disk.name} `;
    let disk = tr ? `kalıcı disk ${named}${formatMib(sizeMib)}` : `persistent disk ${named}${formatMib(sizeMib)}`;
    const requested = machine.disk === null ? machine.workspaceRequestedSizeMib : machine.disk.requestedSizeMib;
    if (requested !== null) {
      disk += tr ? ` (sonraki başlatmada ${formatMib(requested)})` : ` (${formatMib(requested)} at next start)`;
    }
    parts.push(disk);
  } else if (machine.diskMib !== null) {
    parts.push(tr ? `geçici disk ${formatMib(machine.diskMib)}` : `temporary disk ${formatMib(machine.diskMib)}`);
  }
  return parts.join(' · ');
}

export function renderStatus(machine: Machine, info: IdleInfo, lang: Lang): string {
  const tr = lang === 'tr';
  let status = statusLabel(machine.status, lang);
  if (machine.status === 'paused' && machine.pausedReason !== null) {
    status += ` (${pausedReasonLabel(machine.pausedReason, lang)})`;
  }
  if (machine.statusReason !== null && machine.status === 'error') {
    status += ` (${statusReasonLabel(machine.statusReason, lang)})`;
  }
  const autoPause = !machine.autoPause
    ? tr
      ? 'kapalı'
      : 'off'
    : info.autoPauseInMinutes !== null
      ? tr
        ? `${formatMinutes(info.autoPauseInMinutes, lang)} sonra`
        : `in ${formatMinutes(info.autoPauseInMinutes, lang)}`
      : machine.idleTimeoutMinutes !== null
        ? tr
          ? `${formatMinutes(machine.idleTimeoutMinutes, lang)} boşta kalınca`
          : `after ${formatMinutes(machine.idleTimeoutMinutes, lang)} idle`
        : '-';
  const lastActive =
    machine.lastActiveAt === null
      ? '-'
      : `${formatDateTime(machine.lastActiveAt, lang)}${
          info.idleMinutes === null
            ? ''
            : tr
              ? ` (${formatMinutes(info.idleMinutes, lang)} önce)`
              : ` (${formatMinutes(info.idleMinutes, lang)} ago)`
        }`;
  const source =
    machine.sourceLabel === null
      ? '-'
      : `${machine.sourceLabel}${machine.sourceType === null ? '' : ` (${machine.sourceType})`}`;
  const fields: [string, string][] = [
    [tr ? 'Ad' : 'Name', machine.name],
    [tr ? 'Kimlik' : 'Id', machine.id],
    [tr ? 'Durum' : 'Status', status],
    [tr ? 'Kaynaklar' : 'Resources', resourcesText(machine, lang)],
    [tr ? 'Kaynak imaj' : 'Source', source],
    [tr ? 'Oluşturulma' : 'Created', formatDateTime(machine.createdAt, lang)],
    [tr ? 'Son etkinlik' : 'Last active', lastActive],
    [tr ? 'Otomatik duraklatma' : 'Auto-pause', autoPause],
  ];
  if (machine.envKeys !== null) {
    fields.push([
      tr ? 'Ortam değişkenleri' : 'Env vars',
      machine.envKeys.length === 0 ? '-' : machine.envKeys.join(', '),
    ]);
  }
  return renderFields(fields);
}

const setCommand: CommandSpec = {
  name: 'set',
  aliases: ['configure'],
  summary: {
    tr: 'Makinenin boşta durdurma süresini ve otomatik duraklatmasını değiştirir',
    en: 'Change a machine’s idle timeout and auto-pause',
  },
  usage: 'machines set <ad> [--idle-timeout <dakika>] [--auto-pause | --no-auto-pause]',
  examples: ['hb machines set web --idle-timeout 10', 'hb set web --auto-pause', 'hb set web --no-auto-pause'],
  maxPositionals: 1,
  options: {
    'idle-timeout': IDLE_TIMEOUT_OPTION,
    'auto-pause': {
      type: 'boolean',
      description: { tr: 'Otomatik duraklatmayı aç', en: 'Turn auto-pause on' },
    },
    'no-auto-pause': NO_AUTO_PAUSE_OPTION,
  },
  async run(ctx) {
    const ref = requireMachineArg(ctx);
    const on = booleanValue(ctx.args.values, 'auto-pause');
    const off = booleanValue(ctx.args.values, 'no-auto-pause');
    if (on && off) throw cliError('CONFLICTING_OPTIONS', { first: '--auto-pause', second: '--no-auto-pause' });
    const idleTimeout = idleTimeoutValue(ctx);
    const body: JsonObject = {};
    if (idleTimeout !== undefined) body.idleTimeoutMinutes = idleTimeout;
    if (on) body.autoPause = true;
    if (off) body.autoPause = false;
    if (Object.keys(body).length === 0) {
      throw cliError('MISSING_ARGUMENT', { name: '--idle-timeout | --auto-pause | --no-auto-pause' });
    }
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const updated = await api.request('PATCH', apiPath`/sandboxes/${machine.id}`, parseMachine, { body });
    const { lang } = ctx;
    const autoPause = !updated.autoPause
      ? lang === 'tr'
        ? 'kapalı'
        : 'off'
      : updated.idleTimeoutMinutes !== null
        ? lang === 'tr'
          ? `${formatMinutes(updated.idleTimeoutMinutes, lang)} boşta kalınca`
          : `after ${formatMinutes(updated.idleTimeoutMinutes, lang)} idle`
        : lang === 'tr'
          ? 'açık'
          : 'on';
    ctx.out.result(
      lang === 'tr'
        ? `Makine ayarlandı: ${updated.name} (otomatik duraklatma: ${autoPause})`
        : `Machine updated: ${updated.name} (auto-pause: ${autoPause})`,
      updated.raw,
    );
  },
};

const statusCommand: CommandSpec = {
  name: 'status',
  aliases: ['show'],
  summary: {
    tr: 'Makinenin durumu, boşta kalma süresi ve otomatik duraklatma',
    en: 'Machine state, idle time and auto-pause',
  },
  usage: 'machines status <ad>',
  examples: ['hb machines status web', 'hb status web --json'],
  maxPositionals: 1,
  async run(ctx) {
    const ref = requireMachineArg(ctx);
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref, { detail: true });
    const info = idleInfo(machine, Date.now());
    ctx.out.result(renderStatus(machine, info, ctx.lang), {
      ...machine.raw,
      idleMinutes: info.idleMinutes,
      autoPauseInMinutes: info.autoPauseInMinutes,
    });
  },
};

export const MACHINE_SUBCOMMANDS: readonly CommandSpec[] = [
  listCommand,
  createCommand,
  statusCommand,
  setCommand,
  pauseCommand,
  resumeCommand,
  removeCommand,
];

export const machinesCommand: CommandSpec = {
  name: 'machines',
  aliases: ['machine', 'm'],
  summary: {
    tr: 'Makine yönetimi (ls, create, status, set, pause, resume, rm)',
    en: 'Manage machines (ls, create, status, set, pause, resume, rm)',
  },
  usage: 'machines <alt komut> [ad] [seçenekler]',
  examples: ['hb machines ls', 'hb machines create web', 'hb machines rm web --yes'],
  notes: {
    tr: 'Kısa yollar: hb ls · hb create · hb status · hb set · hb pause · hb resume · hb rm',
    en: 'Shortcuts: hb ls · hb create · hb status · hb set · hb pause · hb resume · hb rm',
  },
  subcommands: MACHINE_SUBCOMMANDS,
};

/** Top-level shortcuts (`hb ls`, `hb rm web`), hidden from the root help to keep it short. */
export const MACHINE_SHORTCUTS: readonly CommandSpec[] = MACHINE_SUBCOMMANDS.map((command) => ({
  ...command,
  hidden: true,
}));

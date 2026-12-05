import { booleanValue, stringValue } from '../args/parse';
import { parseBudgetList, parseMachineUsage, parseTlAmount, parseBudget, type Budget } from '../api/budgets';
import { resolveMachine } from '../api/resolve-machine';
import { ExitCode } from '../errors/exit-codes';
import { parseCreditOverview, parseLedgerPage } from '../api/credits';
import { cliError } from '../errors/cli-error';
import { formatDateTime, formatMinutes, renderFields, renderTable } from '../format';
import { apiPath } from '../http/client';
import type { Lang } from '../i18n';
import type { CommandContext, CommandSpec } from './types';

const LEDGER_DEFAULT = 20;
const LEDGER_MAX = 100;

/** Kuruş as Turkish lira, e.g. 123450 → "1.234,50 TL" (sign kept; a negative balance means debt). */
export function formatKurus(kurus: number): string {
  const lira = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(kurus / 100);
  return `${lira} TL`;
}

type Labels = Readonly<Record<string, { tr: string; en: string }>>;

const STATE_LABELS: Labels = {
  ok: { tr: 'yeterli', en: 'ok' },
  low: { tr: 'azaldı (%20 ve altı)', en: 'low (20% or less left)' },
  exhausted: { tr: 'bitti', en: 'exhausted' },
};

const TYPE_LABELS: Labels = {
  grant: { tr: 'yükleme', en: 'grant' },
  usage: { tr: 'kullanım', en: 'usage' },
  adjustment: { tr: 'düzeltme', en: 'adjustment' },
  expiry: { tr: 'süre dolumu', en: 'expiry' },
  refund: { tr: 'iade', en: 'refund' },
  reversal: { tr: 'geri alma', en: 'reversal' },
};

const SOURCE_LABELS: Labels = {
  beta: { tr: 'beta', en: 'beta' },
  paid: { tr: 'yüklenen', en: 'topped up' },
  promo: { tr: 'promosyon', en: 'promo' },
  operator: { tr: 'Hadronbox', en: 'Hadronbox' },
};

function label(table: Labels, key: string, lang: Lang): string {
  return table[key]?.[lang] ?? key;
}

const ledgerCommand: CommandSpec = {
  name: 'ledger',
  summary: { tr: 'Bakiye hareketlerini (en yeni önce) listeler', en: 'List balance movements (newest first)' },
  usage: 'credits ledger [--limit <n>]',
  examples: ['hb credits ledger', 'hb credits ledger --limit 50', 'hb credits ledger --json'],
  notes: {
    tr: `Saatlik kullanım satırları günlük tek satırda toplanır. --limit 1–${LEDGER_MAX} (varsayılan ${LEDGER_DEFAULT}).`,
    en: `Hourly usage rows are folded into one row per day. --limit 1–${LEDGER_MAX} (default ${LEDGER_DEFAULT}).`,
  },
  maxPositionals: 0,
  options: {
    limit: {
      type: 'string',
      valueName: 'n',
      description: {
        tr: `Satır sayısı (1–${LEDGER_MAX}, varsayılan ${LEDGER_DEFAULT})`,
        en: `Number of rows (1–${LEDGER_MAX}, default ${LEDGER_DEFAULT})`,
      },
    },
  },
  async run(ctx) {
    const raw = stringValue(ctx.args.values, 'limit');
    if (raw !== undefined && (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > LEDGER_MAX)) {
      throw cliError('INVALID_OPTION_VALUE', { option: '--limit', value: raw, allowed: `1–${LEDGER_MAX}` });
    }
    const limit = raw === undefined ? LEDGER_DEFAULT : Number(raw);
    const api = await ctx.services.api();
    const page = await api.get(apiPath`/credits/ledger`, parseLedgerPage, { query: { limit } });
    const { lang } = ctx;
    const human =
      page.items.length === 0
        ? lang === 'tr'
          ? 'Henüz bakiye hareketi yok.'
          : 'No balance movements yet.'
        : renderTable(
            lang === 'tr' ? ['TARİH', 'TÜR', 'TUTAR', 'BAKİYE'] : ['DATE', 'TYPE', 'AMOUNT', 'BALANCE'],
            page.items.map((e) => [
              e.date ?? formatDateTime(e.createdAt, lang),
              label(TYPE_LABELS, e.type, lang),
              `${e.amountKurus > 0 ? '+' : ''}${formatKurus(e.amountKurus)}`,
              formatKurus(e.balanceAfterKurus),
            ]),
          );
    ctx.out.result(human, page.raw);
  },
};

const BUDGET_STATE: Labels = {
  ok: { tr: 'normal', en: 'ok' },
  warning: { tr: 'uyarı eşiğinde', en: 'at warning' },
  exceeded: { tr: 'doldu', en: 'used up' },
};
const BUDGET_ACTION: Labels = {
  pause: { tr: 'duraklat', en: 'pause' },
  warn: { tr: 'yalnız uyar', en: 'warn only' },
};

function budgetTarget(b: Budget, lang: Lang): string {
  if (b.sandboxId === null) return lang === 'tr' ? 'organizasyon' : 'organization';
  return `${lang === 'tr' ? 'makine' : 'machine'} ${b.sandboxName ?? b.sandboxId}`;
}

const MACHINE_OPTION = {
  type: 'string',
  valueName: 'makine',
  description: {
    tr: 'Makine bütçesi (ad ya da kimlik); verilmezse organizasyon bütçesi',
    en: 'Machine budget (name or id); without it the organization budget',
  },
} as const;

/** The live budget of a target: the organization (no --machine) or one machine. */
async function findBudget(ctx: CommandContext): Promise<{ budget: Budget | null; sandboxId: string | null; label: string }> {
  const api = await ctx.services.api();
  const ref = stringValue(ctx.args.values, 'machine');
  const machine = ref === undefined ? null : await resolveMachine(api, ref);
  const list = await api.get(apiPath`/credits/budgets`, parseBudgetList);
  const sandboxId = machine?.id ?? null;
  const budget = list.items.find((b) => b.sandboxId === sandboxId) ?? null;
  const label = machine
    ? `${ctx.lang === 'tr' ? 'makine' : 'machine'} ${machine.name}`
    : ctx.lang === 'tr'
      ? 'organizasyon'
      : 'organization';
  return { budget, sandboxId, label };
}

const BUDGET_NOTE = {
  tr: 'Bütçe bu ayki (İstanbul saatiyle) harcamaya bakar; %80 (--warn) uyarı, %100 eylem: duraklat (varsayılan) ya da yalnız uyar. Bakiye yaptırımından bağımsız çalışır. Ölçüm birkaç dakika geriden gelir; sınır yaklaşık uygulanır. Duraklatılan makineler kendiliğinden devam etmez. Değiştirmek için sahip ya da yönetici olmalısın.',
  en: 'A budget looks at this month’s spend (Istanbul time); warning at 80% (--warn), at 100% the action: pause (default) or warn only. It works independently of balance enforcement. Metering lags a few minutes, so the limit is approximate. Paused machines do not resume on their own. Changing budgets needs the owner or admin role.',
};

const budgetListCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: { tr: 'Harcama bütçelerini ve bu ayki harcamayı listeler', en: 'List spend budgets and this month’s spend' },
  usage: 'credits budget ls',
  examples: ['hb credits budget ls', 'hb credits budget ls --json'],
  maxPositionals: 0,
  async run(ctx) {
    const api = await ctx.services.api();
    const list = await api.get(apiPath`/credits/budgets`, parseBudgetList);
    const { lang } = ctx;
    const tr = lang === 'tr';
    const head = `${tr ? 'Bu ayki harcama' : 'Spend this month'}: ${formatKurus(list.organizationSpentKurus)}`;
    const human =
      list.items.length === 0
        ? `${head}\n${tr ? 'Henüz bütçe yok. Eklemek için: hb credits budget set --limit <TL>' : 'No budgets yet. Add one with: hb credits budget set --limit <TL>'}`
        : `${head}\n\n${renderTable(
            tr ? ['HEDEF', 'HARCANAN', 'SINIR', '%', 'UYARI', 'EYLEM', 'DURUM'] : ['TARGET', 'SPENT', 'LIMIT', '%', 'WARN', 'ACTION', 'STATE'],
            list.items.map((b) => [
              budgetTarget(b, lang),
              formatKurus(b.spentKurus),
              formatKurus(b.limitKurus),
              tr ? `%${b.usedPercent}` : `${b.usedPercent}%`,
              tr ? `%${b.warnPercent}` : `${b.warnPercent}%`,
              label(BUDGET_ACTION, b.action, lang),
              label(BUDGET_STATE, b.state, lang),
            ]),
          )}`;
    ctx.out.result(human, list.raw);
  },
};

const budgetSetCommand: CommandSpec = {
  name: 'set',
  summary: {
    tr: 'Organizasyon ya da makine için aylık bütçe koyar veya değiştirir',
    en: 'Set or change the monthly budget of the organization or a machine',
  },
  usage: 'credits budget set --limit <TL> [--machine <makine>] [--warn <yüzde>] [--action pause|warn]',
  examples: [
    'hb credits budget set --limit 200',
    'hb credits budget set --machine web --limit 50 --action warn',
    'hb credits budget set --limit 500 --warn 90',
  ],
  notes: BUDGET_NOTE,
  maxPositionals: 0,
  options: {
    limit: {
      type: 'string',
      valueName: 'TL',
      description: { tr: 'Aylık sınır, TL (KDV dahil, 1–1.000.000)', en: 'Monthly limit in TL (VAT included, 1–1,000,000)' },
    },
    machine: MACHINE_OPTION,
    warn: {
      type: 'string',
      valueName: 'yüzde',
      description: { tr: 'Uyarı eşiği, 1–99 (varsayılan 80)', en: 'Warning threshold, 1–99 (default 80)' },
    },
    action: {
      type: 'string',
      valueName: 'pause|warn',
      description: {
        tr: 'Sınırda: pause = çalışan makineleri duraklat (varsayılan), warn = yalnız uyar',
        en: 'At the limit: pause = pause running machines (default), warn = warn only',
      },
    },
  },
  async run(ctx) {
    const limitRaw = stringValue(ctx.args.values, 'limit');
    const warnRaw = stringValue(ctx.args.values, 'warn');
    const action = stringValue(ctx.args.values, 'action');
    const limitKurus = limitRaw === undefined ? undefined : parseTlAmount(limitRaw);
    if (limitKurus === null) {
      throw cliError('INVALID_OPTION_VALUE', { option: '--limit', value: limitRaw ?? '', allowed: '1–1000000' });
    }
    if (warnRaw !== undefined && (!/^\d{1,2}$/.test(warnRaw) || Number(warnRaw) < 1)) {
      throw cliError('INVALID_OPTION_VALUE', { option: '--warn', value: warnRaw, allowed: '1–99' });
    }
    if (action !== undefined && action !== 'pause' && action !== 'warn') {
      throw cliError('INVALID_OPTION_VALUE', { option: '--action', value: action, allowed: 'pause, warn' });
    }
    const api = await ctx.services.api();
    const { budget, sandboxId, label: target } = await findBudget(ctx);
    const changes = {
      ...(limitKurus !== undefined ? { limitKurus } : {}),
      ...(warnRaw !== undefined ? { warnPercent: Number(warnRaw) } : {}),
      ...(action !== undefined ? { action } : {}),
    };
    let saved: Budget;
    if (budget) {
      if (Object.keys(changes).length === 0) throw cliError('MISSING_ARGUMENT', { name: '--limit / --warn / --action' });
      saved = await api.request('PATCH', apiPath`/credits/budgets/${budget.id}`, parseBudget, { body: changes });
    } else {
      if (limitKurus === undefined) throw cliError('MISSING_ARGUMENT', { name: '--limit' });
      saved = await api.post(apiPath`/credits/budgets`, parseBudget, {
        body: { ...changes, ...(sandboxId ? { sandboxId } : {}) },
      });
    }
    const tr = ctx.lang === 'tr';
    const human = tr
      ? `Bütçe ${budget ? 'güncellendi' : 'eklendi'} (${target}): ${formatKurus(saved.limitKurus)} / ay, uyarı %${saved.warnPercent}, sınırda: ${label(BUDGET_ACTION, saved.action, 'tr')}. Bu ay: ${formatKurus(saved.spentKurus)}.`
      : `Budget ${budget ? 'updated' : 'added'} (${target}): ${formatKurus(saved.limitKurus)} / month, warning ${saved.warnPercent}%, at the limit: ${label(BUDGET_ACTION, saved.action, 'en')}. This month: ${formatKurus(saved.spentKurus)}.`;
    ctx.out.result(human, saved.raw);
  },
};

const budgetRemoveCommand: CommandSpec = {
  name: 'rm',
  aliases: ['delete'],
  summary: {
    tr: 'Organizasyon ya da makine bütçesini kaldırır (onay ister; --yes ile atlanır)',
    en: 'Remove the organization or a machine budget (asks first; --yes skips)',
  },
  usage: 'credits budget rm [--machine <makine>] [--yes]',
  examples: ['hb credits budget rm', 'hb credits budget rm --machine web --yes'],
  notes: {
    tr: 'Bütçenin duraklattığı makineler kendiliğinden devam etmez; hb machines resume ile devam ettir.',
    en: 'Machines the budget paused do not resume on their own; resume them with hb machines resume.',
  },
  maxPositionals: 0,
  options: {
    machine: MACHINE_OPTION,
    yes: { type: 'boolean', short: 'y', description: { tr: 'Onay sorma', en: 'Do not ask for confirmation' } },
  },
  async run(ctx) {
    const api = await ctx.services.api();
    const { budget, label: target } = await findBudget(ctx);
    if (!budget) throw cliError('BUDGET_NOT_SET', { target });
    const tr = ctx.lang === 'tr';
    if (!booleanValue(ctx.args.values, 'yes')) {
      if (!ctx.interactive) throw cliError('CONFIRMATION_REQUIRED');
      const question = tr ? `${target} bütçesi kaldırılsın mı?` : `Remove the ${target} budget?`;
      if (!(await ctx.prompt.confirm(question, ctx.lang))) {
        ctx.out.info(tr ? 'İptal edildi.' : 'Cancelled.');
        return ExitCode.OK;
      }
    }
    await api.delete(apiPath`/credits/budgets/${budget.id}`, () => undefined);
    ctx.out.result(tr ? `Bütçe kaldırıldı (${target}).` : `Budget removed (${target}).`, { id: budget.id, deleted: true });
    return ExitCode.OK;
  },
};

const budgetCommand: CommandSpec = {
  name: 'budget',
  aliases: ['budgets'],
  summary: { tr: 'Aylık harcama bütçeleri (uyar / duraklat)', en: 'Monthly spend budgets (warn / pause)' },
  usage: 'credits budget [ls|set|rm]',
  examples: ['hb credits budget', 'hb credits budget set --limit 200', 'hb credits budget rm --machine web'],
  notes: BUDGET_NOTE,
  maxPositionals: 0,
  subcommands: [budgetListCommand, budgetSetCommand, budgetRemoveCommand],
  run: (ctx) => budgetListCommand.run?.(ctx) ?? Promise.resolve(),
};

export const CREDITS_SUBCOMMANDS: readonly CommandSpec[] = [ledgerCommand, budgetCommand];

/** `hb credits --machine <m>`: one machine's spend this month, hourly rate, current run and budget. */
async function machineUsage(ctx: CommandContext, ref: string): Promise<void> {
  const api = await ctx.services.api();
  const machine = await resolveMachine(api, ref);
  const usage = await api.get(apiPath`/sandboxes/${machine.id}/usage`, parseMachineUsage);
  const tr = ctx.lang === 'tr';
  const fields: Array<readonly [string, string]> = [
    [tr ? 'Makine' : 'Machine', machine.name],
    [tr ? 'Bu ay harcanan' : 'Spent this month', formatKurus(usage.monthSpentKurus)],
    [
      tr ? 'Saatlik hız' : 'Hourly rate',
      usage.hourlyRateKurus > 0
        ? formatKurus(usage.hourlyRateKurus)
        : usage.runningRateKurusPerHour === null
          ? '-'
          : tr
            ? `çalışmıyor (çalışırken ${formatKurus(usage.runningRateKurusPerHour)})`
            : `not running (${formatKurus(usage.runningRateKurusPerHour)} while running)`,
    ],
    [
      tr ? 'Bu çalıştırma' : 'This run',
      usage.currentRun
        ? `${tr ? 'yaklaşık' : 'about'} ${formatKurus(usage.currentRun.costKurus)} · ${formatMinutes(usage.currentRun.minutes, ctx.lang)}`
        : '-',
    ],
    [
      tr ? 'Bütçe' : 'Budget',
      usage.budget
        ? `${formatKurus(usage.budget.spentKurus)} / ${formatKurus(usage.budget.limitKurus)} (${tr ? `%${usage.budget.usedPercent}` : `${usage.budget.usedPercent}%`}, ${label(BUDGET_ACTION, usage.budget.action, ctx.lang)})`
        : '-',
    ],
  ];
  ctx.out.result(
    `${renderFields(fields)}\n\n${tr ? 'Tutarlar yaklaşıktır; ölçüm birkaç dakika geriden gelir.' : 'Amounts are approximate; metering lags a few minutes.'}`,
    usage.raw,
  );
}

export const creditsCommand: CommandSpec = {
  name: 'credits',
  aliases: ['balance'],
  summary: {
    tr: 'Bakiyeni, durumunu, saatlik harcamanı ve tahmini kalan süreni gösterir',
    en: 'Show your balance, state, hourly burn and estimated time left',
  },
  usage: 'credits [ledger|budget] [--machine <makine>]',
  examples: ['hb credits', 'hb balance --json', 'hb credits ledger --limit 50', 'hb credits --machine web', 'hb credits budget'],
  notes: {
    tr: 'Bakiye yaptırımı şu an kapalı: bakiye bitse de makinelerin duraklatılmaz. Açıldığında çalışan makineler duraklatılır; verilerin korunur. Ayrıntı: https://hadronbox.tr/panel/bakiye',
    en: 'Balance enforcement is currently off: machines are not paused when the balance runs out. Once it is on, running machines are paused; your data is kept. Details: https://hadronbox.tr/panel/bakiye',
  },
  maxPositionals: 0,
  options: {
    machine: {
      type: 'string',
      valueName: 'makine',
      description: {
        tr: 'Bir makinenin bu ayki harcaması, saatlik hızı ve bütçesi (ad ya da kimlik)',
        en: 'One machine’s spend this month, hourly rate and budget (name or id)',
      },
    },
  },
  subcommands: CREDITS_SUBCOMMANDS,
  async run(ctx) {
    const machineRef = stringValue(ctx.args.values, 'machine');
    if (machineRef !== undefined) return machineUsage(ctx, machineRef);
    const api = await ctx.services.api();
    const credit = await api.get(apiPath`/credits`, parseCreditOverview);
    const { lang } = ctx;
    const tr = lang === 'tr';
    const fields: Array<readonly [string, string]> = [
      [tr ? 'Bakiye' : 'Balance', formatKurus(credit.balanceKurus)],
      [tr ? 'Durum' : 'State', label(STATE_LABELS, credit.state, lang)],
      [tr ? 'Kullanılan' : 'Used', `%${credit.usedPercent.toLocaleString('tr-TR')}`],
      [
        tr ? 'Saatlik harcama' : 'Burn per hour',
        credit.burnRateKurusPerHour === null ? '-' : formatKurus(credit.burnRateKurusPerHour),
      ],
      [
        tr ? 'Tahmini kalan' : 'Estimated left',
        credit.estimatedRemainingMinutes === null ? '-' : formatMinutes(credit.estimatedRemainingMinutes, lang),
      ],
    ];
    let human = renderFields(fields);
    if (credit.expiringLots.length > 0) {
      human += `\n\n${tr ? 'Yakında süresi dolacak (14 gün içinde)' : 'Expiring soon (within 14 days)'}:\n`;
      human += renderTable(
        tr ? ['KAYNAK', 'KALAN', 'SON TARİH'] : ['SOURCE', 'LEFT', 'EXPIRES'],
        credit.expiringLots.map((lot) => [
          label(SOURCE_LABELS, lot.source, lang),
          formatKurus(lot.remainingKurus),
          formatDateTime(lot.expiresAt, lang),
        ]),
      );
    }
    ctx.out.result(human, credit.raw);
  },
};

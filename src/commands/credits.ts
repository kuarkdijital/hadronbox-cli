import { stringValue } from '../args/parse';
import { parseCreditOverview, parseLedgerPage } from '../api/credits';
import { cliError } from '../errors/cli-error';
import { formatDateTime, formatMinutes, renderFields, renderTable } from '../format';
import { apiPath } from '../http/client';
import type { Lang } from '../i18n';
import type { CommandSpec } from './types';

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

export const CREDITS_SUBCOMMANDS: readonly CommandSpec[] = [ledgerCommand];

export const creditsCommand: CommandSpec = {
  name: 'credits',
  aliases: ['balance'],
  summary: {
    tr: 'Bakiyeni, durumunu, saatlik harcamanı ve tahmini kalan süreni gösterir',
    en: 'Show your balance, state, hourly burn and estimated time left',
  },
  usage: 'credits [ledger]',
  examples: ['hb credits', 'hb balance --json', 'hb credits ledger --limit 50'],
  notes: {
    tr: 'Bakiye yaptırımı şu an kapalı: bakiye bitse de makinelerin duraklatılmaz. Açıldığında çalışan makineler duraklatılır; verilerin korunur. Ayrıntı: https://hadronbox.tr/panel/bakiye',
    en: 'Balance enforcement is currently off: machines are not paused when the balance runs out. Once it is on, running machines are paused; your data is kept. Details: https://hadronbox.tr/panel/bakiye',
  },
  maxPositionals: 0,
  subcommands: CREDITS_SUBCOMMANDS,
  async run(ctx) {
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

import { toJsonObject, type JsonObject } from '../json';
import { bool, num, obj, optNum, optStr, str } from './fields';

/** Lot that expires soon (`GET /credits` → expiringLots). */
export interface ExpiringLot {
  readonly source: string;
  readonly remainingKurus: number;
  readonly expiresAt: string;
}

/** `GET /credits` (server-side CreditOverview), the fields the CLI shows. `raw` is printed as is with --json. */
export interface CreditOverview {
  readonly balanceKurus: number;
  readonly state: string;
  readonly cycleBaseKurus: number;
  readonly usedPercent: number;
  readonly burnRateKurusPerHour: number | null;
  readonly estimatedRemainingMinutes: number | null;
  readonly expiringLots: readonly ExpiringLot[];
  readonly enforced: boolean;
  readonly raw: JsonObject;
}

export function parseCreditOverview(value: unknown): CreditOverview {
  const raw = toJsonObject(value);
  const record = obj(raw, 'credits');
  const lots = record.expiringLots;
  if (!Array.isArray(lots)) throw new Error('expiringLots: expected an array');
  return {
    balanceKurus: num(record, 'balanceKurus'),
    state: str(record, 'state'),
    cycleBaseKurus: num(record, 'cycleBaseKurus'),
    usedPercent: num(record, 'usedPercent'),
    burnRateKurusPerHour: optNum(record, 'burnRateKurusPerHour'),
    estimatedRemainingMinutes: optNum(record, 'estimatedRemainingMinutes'),
    expiringLots: lots.map((lot) => {
      const l = obj(lot, 'expiringLots[]');
      return { source: str(l, 'source'), remainingKurus: num(l, 'remainingKurus'), expiresAt: str(l, 'expiresAt') };
    }),
    enforced: bool(record, 'enforced', false),
    raw,
  };
}

/** One ledger row (`GET /credits/ledger` → items[]). */
export interface LedgerEntry {
  readonly id: string;
  readonly type: string;
  readonly amountKurus: number;
  readonly balanceAfterKurus: number;
  readonly createdAt: string;
  readonly date: string | null;
  readonly raw: JsonObject;
}

export interface LedgerPage {
  readonly items: readonly LedgerEntry[];
  readonly nextCursor: string | null;
  readonly raw: JsonObject;
}

export function parseLedgerPage(value: unknown): LedgerPage {
  const raw = toJsonObject(value);
  const record = obj(raw, 'ledger');
  const items = record.items;
  if (!Array.isArray(items)) throw new Error('items: expected an array');
  return {
    items: items.map((item) => {
      const itemRaw = toJsonObject(item);
      const e = obj(itemRaw, 'items[]');
      return {
        id: str(e, 'id'),
        type: str(e, 'type'),
        amountKurus: num(e, 'amountKurus'),
        balanceAfterKurus: num(e, 'balanceAfterKurus'),
        createdAt: str(e, 'createdAt'),
        date: optStr(e, 'date'),
        raw: itemRaw,
      };
    }),
    nextCursor: optStr(record, 'nextCursor'),
    raw,
  };
}

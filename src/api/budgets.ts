import { toJsonObject, type JsonObject } from '../json';
import { num, obj, optNum, optStr, str } from './fields';

/** One spend budget (`GET /credits/budgets` → items[]). Money is kuruş, KDV dahil. */
export interface Budget {
  readonly id: string;
  readonly scope: string;
  readonly sandboxId: string | null;
  readonly sandboxName: string | null;
  readonly limitKurus: number;
  readonly warnPercent: number;
  readonly action: string;
  readonly spentKurus: number;
  readonly usedPercent: number;
  readonly state: string;
  readonly raw: JsonObject;
}

export interface BudgetList {
  readonly organizationSpentKurus: number;
  readonly items: readonly Budget[];
  readonly raw: JsonObject;
}

export function parseBudget(value: unknown): Budget {
  const raw = toJsonObject(value);
  const b = obj(raw, 'budget');
  return {
    id: str(b, 'id'),
    scope: str(b, 'scope'),
    sandboxId: optStr(b, 'sandboxId'),
    sandboxName: optStr(b, 'sandboxName'),
    limitKurus: num(b, 'limitKurus'),
    warnPercent: num(b, 'warnPercent'),
    action: str(b, 'action'),
    spentKurus: num(b, 'spentKurus'),
    usedPercent: num(b, 'usedPercent'),
    state: str(b, 'state'),
    raw,
  };
}

export function parseBudgetList(value: unknown): BudgetList {
  const raw = toJsonObject(value);
  const record = obj(raw, 'budgets');
  const items = record.items;
  if (!Array.isArray(items)) throw new Error('items: expected an array');
  return { organizationSpentKurus: num(record, 'organizationSpentKurus'), items: items.map(parseBudget), raw };
}

/** `GET /sandboxes/:id/usage`. */
export interface MachineUsage {
  readonly monthSpentKurus: number;
  readonly hourlyRateKurus: number;
  readonly runningRateKurusPerHour: number | null;
  readonly currentRun: { readonly minutes: number; readonly costKurus: number } | null;
  readonly budget: Budget | null;
  readonly raw: JsonObject;
}

export function parseMachineUsage(value: unknown): MachineUsage {
  const raw = toJsonObject(value);
  const u = obj(raw, 'usage');
  const run = u.currentRun === null || u.currentRun === undefined ? null : obj(u.currentRun, 'currentRun');
  return {
    monthSpentKurus: num(u, 'monthSpentKurus'),
    hourlyRateKurus: num(u, 'hourlyRateKurus'),
    runningRateKurusPerHour: optNum(u, 'runningRateKurusPerHour'),
    currentRun: run ? { minutes: num(run, 'minutes'), costKurus: num(run, 'costKurus') } : null,
    budget: u.budget === null || u.budget === undefined ? null : parseBudget(u.budget),
    raw,
  };
}

/** "200", "1.250,50", "1250.5" (TL) → kuruş; null outside 1 .. 1 000 000 TL. */
export function parseTlAmount(text: string): number | null {
  const t = text.trim();
  if (!/^(\d{1,3}(\.\d{3})+(,\d{1,2})?|\d+([.,]\d{1,2})?)$/.test(t)) return null;
  const normalized = /\.\d{3}/.test(t) || t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const tl = Number(normalized);
  if (!Number.isFinite(tl) || tl < 1 || tl > 1_000_000) return null;
  return Math.round(tl * 100);
}

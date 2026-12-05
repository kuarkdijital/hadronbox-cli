import { toJsonObject, type JsonObject } from '../json';
import { bool, num, obj, optNum, optStr } from './fields';

/** `GET /workspace` / `PUT /workspace/size`: the persistent disk, the fields the CLI shows. `raw` is printed with --json. */
export interface WorkspaceDisk {
  readonly exists: boolean;
  readonly sizeGib: number | null;
  readonly pendingSizeGib: number | null;
  readonly includedGib: number;
  readonly choices: readonly number[];
  readonly growAvailable: boolean;
  readonly unavailableReason: string | null;
  readonly extraPricePerGibMonthKurus: number;
  readonly raw: JsonObject;
}

export function parseWorkspaceDisk(value: unknown): WorkspaceDisk {
  const raw = toJsonObject(value);
  const record = obj(raw, 'workspace');
  const choices = record.choices;
  if (!Array.isArray(choices) || !choices.every((c) => typeof c === 'number')) {
    throw new Error('choices: expected an array of numbers');
  }
  return {
    exists: bool(record, 'exists'),
    sizeGib: optNum(record, 'sizeGib'),
    pendingSizeGib: optNum(record, 'pendingSizeGib'),
    includedGib: num(record, 'includedGib'),
    choices: choices as number[],
    growAvailable: bool(record, 'growAvailable', false),
    unavailableReason: optStr(record, 'unavailableReason'),
    extraPricePerGibMonthKurus: num(record, 'extraPricePerGibMonthKurus'),
    raw,
  };
}

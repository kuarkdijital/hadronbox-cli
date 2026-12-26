import { isRecord, toJsonObject, type JsonObject } from '../json';
import { stripControlChars } from '../redact';
import { bool, num, obj, optNum, optStr, str } from './fields';

/**
 * A disk / machine / member name as the CLI prints it (and compares it in `hb disk rm`). `/v1/disks` also lists disks of
 * the legacy volume API, whose names were free text (2–100 characters): control and bidi characters must never reach
 * the terminal (redact.ts rule for server text), also not through the confirmation prompt.
 */
function name(record: Record<string, unknown>, key: string): string {
  return stripControlChars(str(record, key));
}

/**
 * Named persistent disks (ADR-diskler §12, `/v1/disks`). `raw` is the validated response object, printed as is with
 * --json. `:id` of the routes is the disk id (`vol_…`) or its name, so the CLI never resolves a name itself.
 */
export interface DiskRef {
  readonly id: string;
  readonly name: string;
}

export interface Disk {
  readonly id: string;
  readonly name: string;
  /** The name exactly as the API stores it: sent as `confirmName` (never printed; `name` is the printable form). */
  readonly exactName: string;
  readonly sizeGib: number;
  readonly sizeMib: number;
  readonly pendingSizeGib: number | null;
  /** idle | attached | moving | lost; an unknown value reads as "unavailable". */
  readonly state: string;
  readonly attachedMachine: DiskRef | null;
  readonly owner: DiskRef | null;
  readonly ownerLeft: boolean;
  readonly createdAt: string;
  readonly lastBackupAt: string | null;
  readonly monthlyEstimateKurus: number;
  readonly raw: JsonObject;
}

function optRef(record: Record<string, unknown>, key: string): DiskRef | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  const ref = obj(value, key);
  return { id: str(ref, 'id'), name: name(ref, 'name') };
}

export function parseDisk(value: unknown): Disk {
  const raw = toJsonObject(value);
  const record = obj(raw, 'disk');
  return {
    id: str(record, 'id'),
    name: name(record, 'name'),
    exactName: str(record, 'name'),
    sizeGib: num(record, 'sizeGib'),
    sizeMib: num(record, 'sizeMib'),
    pendingSizeGib: optNum(record, 'pendingSizeGib'),
    state: str(record, 'state'),
    attachedMachine: optRef(record, 'attachedMachine'),
    owner: optRef(record, 'owner'),
    ownerLeft: bool(record, 'ownerLeft', false),
    createdAt: str(record, 'createdAt'),
    lastBackupAt: optStr(record, 'lastBackupAt'),
    monthlyEstimateKurus: num(record, 'monthlyEstimateKurus'),
    raw,
  };
}

/** `limits` sibling of GET /disks. */
export interface DiskLimits {
  readonly maxDisks: number;
  readonly usedDisks: number;
  readonly maxTotalGib: number;
  readonly usedTotalGib: number;
  readonly choices: readonly number[];
}

export function parseDiskLimits(value: unknown): DiskLimits {
  const record = obj(value, 'limits');
  const choices = record.choices;
  if (!Array.isArray(choices) || !choices.every((c) => typeof c === 'number')) {
    throw new Error('limits.choices: expected an array of numbers');
  }
  return {
    maxDisks: num(record, 'maxDisks'),
    usedDisks: num(record, 'usedDisks'),
    maxTotalGib: num(record, 'maxTotalGib'),
    usedTotalGib: num(record, 'usedTotalGib'),
    choices: choices as number[],
  };
}

/** `DELETE /disks/:id` (202). */
export interface DiskDeletion {
  readonly id: string;
  readonly name: string;
  readonly hostCleanup: string;
  readonly snapshotCopies: number;
  readonly backupRetentionDays: number;
  readonly raw: JsonObject;
}

export function parseDiskDeletion(value: unknown): DiskDeletion {
  const raw = toJsonObject(value);
  const record = obj(raw, 'deletion');
  return {
    id: str(record, 'id'),
    name: name(record, 'name'),
    hostCleanup: str(record, 'hostCleanup'),
    snapshotCopies: num(record, 'snapshotCopies'),
    backupRetentionDays: num(record, 'backupRetentionDays'),
    raw,
  };
}

/** Same as the server-side disk name rule (checked again by the API). */
export const DISK_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;
/** `diskId` of a machine create: a disk id (`vol_` + uuid) or a disk name (API MACHINE_DISK_REF_PATTERN). */
export const DISK_REF_PATTERN = /^(vol_[0-9a-f-]{36}|[a-z0-9][a-z0-9-]{1,39})$/;
export const DISK_SIZES = ['20', '50', '100'] as const;

/** `meta.warnings` of a success envelope (ADR-diskler §3: EPHEMERAL_WORKSPACE, DISK_NOT_AUTO_ATTACHED). */
export function responseWarnings(body: unknown): string[] {
  if (!isRecord(body) || !isRecord(body.meta) || !Array.isArray(body.meta.warnings)) return [];
  return body.meta.warnings.filter((w): w is string => typeof w === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(w));
}

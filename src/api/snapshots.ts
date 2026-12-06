import { CliError, cliError } from '../errors/cli-error';
import { apiPath, type ApiClient } from '../http/client';
import { toJsonObject, type JsonObject } from '../json';
import { num, obj, optNum, optStr, str } from './fields';
import { parseMachine, type Machine } from './machines';

/** Snapshot ids are `snp_<uuid>`; snapshot names (`^[a-z0-9][a-z0-9-]{1,39}$`) cannot contain "_". */
export const SNAPSHOT_ID_PATTERN = /^snp_[0-9a-f-]{36}$/;
/** Same as the server-side snapshot name rule (checked again by the API). */
export const SNAPSHOT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;

/** Snapshot as `GET/POST /snapshots` returns it. `raw` is printed as is with --json. */
export interface Snapshot {
  readonly id: string;
  readonly name: string;
  /** pending | creating | ready | failed; unknown future values are shown raw. */
  readonly status: string;
  readonly statusReason: string | null;
  readonly sourceMachineName: string | null;
  /** The API sends a decimal string (64-bit); null while it is not measured. */
  readonly sizeBytes: number | null;
  readonly createdAt: string;
  readonly readyAt: string | null;
  readonly raw: JsonObject;
}

function parseSize(record: Record<string, unknown>): number | null {
  const value = record.sizeBytes;
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d{1,18}$/.test(value)) return Number(value);
  throw new Error('sizeBytes: expected a decimal string or null');
}

export function parseSnapshot(value: unknown): Snapshot {
  const raw = toJsonObject(value);
  const record = obj(raw, 'snapshot');
  const source =
    record.sourceMachine === undefined || record.sourceMachine === null
      ? null
      : obj(record.sourceMachine, 'sourceMachine');
  return {
    id: str(record, 'snapshotId'),
    name: str(record, 'name'),
    status: str(record, 'status'),
    statusReason: optStr(record, 'statusReason'),
    sourceMachineName: source === null ? null : optStr(source, 'name'),
    sizeBytes: parseSize(record),
    createdAt: str(record, 'createdAt'),
    readyAt: optStr(record, 'readyAt'),
    raw,
  };
}

/** True once the snapshot will not change any more. */
export function isFinalSnapshot(snapshot: Snapshot): boolean {
  return snapshot.status === 'ready' || snapshot.status === 'failed';
}

const SEARCH_MAX = 100;
const MAX_PAGES = 10;

/** Snapshots of the organization (every page); `search` is a case-insensitive name filter. */
export async function listSnapshots(api: ApiClient, search?: string): Promise<Snapshot[]> {
  const out: Snapshot[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await api.requestPage('/snapshots', parseSnapshot, { query: { page, limit: 100, search } });
    out.push(...result.data);
    if (page >= result.pagination.totalPages) break;
  }
  return out;
}

function notFound(ref: string): CliError {
  const error = cliError('SNAPSHOT_NOT_FOUND_BY_REF', { name: ref });
  // Same code the API uses for a 404, so scripts branch on one value.
  return new CliError({ code: 'SNAPSHOT_NOT_FOUND', exitCode: error.exitCode, message: error.localized });
}

/**
 * Finds a snapshot by id (`snp_…`) or by exact name. The API has no `GET /snapshots/:id`, so both go through the
 * list (a name through the `search` filter, then an exact comparison). Not found → SNAPSHOT_NOT_FOUND (exit 4).
 */
export async function resolveSnapshot(api: ApiClient, ref: string): Promise<Snapshot> {
  const byId = SNAPSHOT_ID_PATTERN.test(ref);
  if (!byId && (ref.length === 0 || ref.length > SEARCH_MAX)) throw notFound(ref);
  const found = (await listSnapshots(api, byId ? undefined : ref)).find((s) => (byId ? s.id === ref : s.name === ref));
  if (found === undefined) throw notFound(ref);
  return found;
}

/** Most machines one fan-out request can open (the API checks again). */
export const FANOUT_MAX_COUNT = 10;

export interface FanoutFailure {
  readonly index: number;
  readonly name: string;
  readonly code: string;
}

/** `POST /snapshots/:id/fanout` result. `raw` is printed as is with --json. */
export interface Fanout {
  readonly created: readonly Machine[];
  readonly failed: readonly FanoutFailure[];
  readonly requested: number;
  readonly hourlyKurusEach: number | null;
  readonly raw: JsonObject;
}

export function parseFanout(value: unknown): Fanout {
  const raw = toJsonObject(value);
  const record = obj(raw, 'fanout');
  const created = Array.isArray(record.created) ? record.created : [];
  const failed = Array.isArray(record.failed) ? record.failed : [];
  const estimate = record.estimate === undefined || record.estimate === null ? {} : obj(record.estimate, 'estimate');
  return {
    created: created.map(parseMachine),
    failed: failed.map((item) => {
      const entry = obj(item, 'failed');
      return { index: num(entry, 'index'), name: str(entry, 'name'), code: str(entry, 'code') };
    }),
    requested: num(record, 'requested'),
    hourlyKurusEach: optNum(estimate, 'hourlyKurusEach'),
    raw,
  };
}

export interface FanoutBody {
  count: number;
  namePrefix?: string;
  size?: string;
  allOrNothing: boolean;
}

/** Opens `count` machines from one snapshot (allOrNothing: nothing opens unless all fit). */
export function fanoutSnapshot(api: ApiClient, snapshotId: string, body: FanoutBody): Promise<Fanout> {
  return api.post(apiPath`/snapshots/${snapshotId}/fanout`, parseFanout, { body: { ...body } });
}

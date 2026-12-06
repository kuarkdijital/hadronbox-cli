import type { ApiClient } from '../http/client';
import { toJsonObject, type JsonObject } from '../json';
import { bool, num, obj, optNum, optStr, str } from './fields';

/** Run ids are `run_<32 hex>` (the API checks again; this only keeps typos off the wire). */
export const RUN_ID_PATTERN = /^run_[0-9a-f]{32}$/;

export const AGENTS = ['claude-code', 'codex', 'gemini-cli', 'aider', 'opencode'] as const;
export const SIZES = ['small', 'medium', 'large'] as const;

/** Statuses after which the run does not change any more. */
const FINAL_STATUSES = ['succeeded', 'failed', 'timed_out', 'cancelled'] as const;

/** Agent run as `GET/POST /agent-runs` returns it. `raw` is printed as is with --json. */
export interface AgentRun {
  readonly id: string;
  /** queued | provisioning | installing | cloning | running | succeeded | failed | timed_out | cancelled. */
  readonly status: string;
  readonly agent: string;
  readonly repoUrl: string;
  readonly branch: string | null;
  readonly task: string;
  readonly size: string;
  readonly timeoutMinutes: number;
  readonly destroyOnFinish: boolean;
  readonly secrets: readonly string[];
  readonly machineId: string | null;
  readonly failureReason: string | null;
  readonly exitCode: number | null;
  readonly changedFiles: number | null;
  readonly diffStat: string | null;
  readonly outputTail: string | null;
  readonly cancelRequested: boolean;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly createdAt: string;
  readonly raw: JsonObject;
}

function names(record: Record<string, unknown>): string[] {
  const value = record.secrets;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error('secrets: expected a list of strings');
  }
  return value as string[];
}

export function parseAgentRun(value: unknown): AgentRun {
  const raw = toJsonObject(value);
  const record = obj(raw, 'agentRun');
  return {
    id: str(record, 'id'),
    status: str(record, 'status'),
    agent: str(record, 'agent'),
    repoUrl: str(record, 'repoUrl'),
    branch: optStr(record, 'branch'),
    task: str(record, 'task'),
    size: str(record, 'size'),
    timeoutMinutes: num(record, 'timeoutMinutes'),
    destroyOnFinish: bool(record, 'destroyOnFinish', false),
    secrets: names(record),
    machineId: optStr(record, 'machineId'),
    failureReason: optStr(record, 'failureReason'),
    exitCode: optNum(record, 'exitCode'),
    changedFiles: optNum(record, 'changedFiles'),
    diffStat: optStr(record, 'diffStat'),
    outputTail: optStr(record, 'outputTail'),
    cancelRequested: bool(record, 'cancelRequested', false),
    startedAt: optStr(record, 'startedAt'),
    finishedAt: optStr(record, 'finishedAt'),
    createdAt: str(record, 'createdAt'),
    raw,
  };
}

/** True once the run will not change any more. */
export function isFinalRun(run: Pick<AgentRun, 'status'>): boolean {
  return (FINAL_STATUSES as readonly string[]).includes(run.status);
}

export interface StartRunBody {
  repoUrl: string;
  branch?: string;
  task: string;
  agent: string;
  secrets?: string[];
  size?: string;
  timeoutMinutes?: number;
  destroyOnFinish?: boolean;
}

export function startRun(api: ApiClient, body: StartRunBody): Promise<AgentRun> {
  return api.post('/agent-runs', parseAgentRun, { body: { ...body } });
}

const MAX_PAGES = 10;

/** Runs of the organization, newest first (up to `max` of them; the API pages 50 at a time). */
export async function listRuns(
  api: ApiClient,
  options: { status?: string; agent?: string; max?: number } = {},
): Promise<AgentRun[]> {
  const max = options.max ?? 50;
  const out: AgentRun[] = [];
  for (let page = 1; page <= MAX_PAGES && out.length < max; page += 1) {
    const result = await api.requestPage('/agent-runs', parseAgentRun, {
      query: { page, limit: Math.min(50, max), status: options.status, agent: options.agent },
    });
    out.push(...result.data);
    if (page >= result.pagination.totalPages) break;
  }
  return out.slice(0, max);
}

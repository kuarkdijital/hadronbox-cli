import { apiPath, type ApiClient } from '../http/client';
import { toJsonObject, type JsonObject } from '../json';
import { bool, obj, optNum, optStr, str } from './fields';

/** Comparison ids are `rgrp_<32 hex>` (the API checks again; this only keeps typos off the wire). */
export const GROUP_ID_PATTERN = /^rgrp_[0-9a-f]{32}$/;

/** Fewest and most agents in one comparison. */
export const GROUP_MIN_AGENTS = 2;
export const GROUP_MAX_AGENTS = 4;

export interface GroupRun {
  readonly id: string;
  readonly agent: string;
  readonly status: string;
  readonly machineId: string | null;
  readonly destroyOnFinish: boolean;
  readonly failureReason: string | null;
  readonly durationSeconds: number | null;
  readonly costKurus: number | null;
  readonly exitCode: number | null;
  readonly changedFiles: number | null;
  readonly diffStat: string | null;
}

/** Comparison as `GET/POST /agent-run-groups` returns it. `raw` is printed as is with --json. */
export interface AgentRunGroup {
  readonly id: string;
  readonly name: string | null;
  readonly repoUrl: string;
  readonly branch: string | null;
  readonly task: string;
  /** running | finished */
  readonly status: string;
  readonly totalCostKurus: number | null;
  readonly runs: readonly GroupRun[];
  readonly createdAt: string;
  readonly raw: JsonObject;
}

function parseGroupRun(value: unknown): GroupRun {
  const record = obj(value, 'run');
  return {
    id: str(record, 'id'),
    agent: str(record, 'agent'),
    status: str(record, 'status'),
    machineId: optStr(record, 'machineId'),
    destroyOnFinish: bool(record, 'destroyOnFinish', false),
    failureReason: optStr(record, 'failureReason'),
    durationSeconds: optNum(record, 'durationSeconds'),
    costKurus: optNum(record, 'costKurus'),
    exitCode: optNum(record, 'exitCode'),
    changedFiles: optNum(record, 'changedFiles'),
    diffStat: optStr(record, 'diffStat'),
  };
}

export function parseAgentRunGroup(value: unknown): AgentRunGroup {
  const raw = toJsonObject(value);
  const record = obj(raw, 'agentRunGroup');
  const runs = record.runs;
  if (!Array.isArray(runs)) throw new Error('runs: expected a list');
  return {
    id: str(record, 'id'),
    name: optStr(record, 'name'),
    repoUrl: str(record, 'repoUrl'),
    branch: optStr(record, 'branch'),
    task: str(record, 'task'),
    status: str(record, 'status'),
    totalCostKurus: optNum(record, 'totalCostKurus'),
    runs: runs.map(parseGroupRun),
    createdAt: str(record, 'createdAt'),
    raw,
  };
}

export interface StartGroupBody {
  repoUrl: string;
  branch?: string;
  task: string;
  agents: string[];
  secrets?: string[];
  size?: string;
  timeoutMinutes?: number;
  destroyOnFinish?: boolean;
}

export function startGroup(api: ApiClient, body: StartGroupBody): Promise<AgentRunGroup> {
  return api.post('/agent-run-groups', parseAgentRunGroup, { body: { ...body } });
}

export function getGroup(api: ApiClient, id: string): Promise<AgentRunGroup> {
  return api.get(apiPath`/agent-run-groups/${id}`, parseAgentRunGroup);
}

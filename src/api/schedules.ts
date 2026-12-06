import { toJsonObject, type JsonObject } from '../json';
import { bool, num, obj, optNum, optStr, str } from './fields';

/** Contract limits of a scheduled job (F4): the same checks as the API, so a typo fails before a request. */
export const SCHEDULE_JOB_ID_PATTERN = /^sch_[0-9a-f]{32}$/;
export const SCHEDULE_NAME_MAX = 80;
export const SCHEDULE_COMMAND_MAX = 2000;
export const SCHEDULE_TIMEOUT_MAX_MINUTES = 60;
export const SCHEDULE_DEFAULT_TIMEOUT_MINUTES = 30;

/** One scheduled job (`GET /sandboxes/:id/schedules`, `GET /schedules/:id`). Unknown future states are shown raw. */
export interface Schedule {
  readonly id: string;
  readonly sandboxId: string;
  readonly name: string;
  readonly cron: string;
  readonly command: string;
  readonly timeoutMinutes: number;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
  readonly consecutiveFailures: number;
  readonly lastRunAt: string | null;
  readonly lastStatus: string | null;
  readonly nextRunAt: string | null;
  readonly triggerEnabled: boolean;
  readonly triggerUrl: string | null;
  readonly raw: JsonObject;
}

export function parseSchedule(value: unknown): Schedule {
  const raw = toJsonObject(value);
  const s = obj(raw, 'schedule');
  return {
    id: str(s, 'id'),
    sandboxId: str(s, 'sandboxId'),
    name: str(s, 'name'),
    cron: str(s, 'cron'),
    command: str(s, 'command'),
    timeoutMinutes: num(s, 'timeoutMinutes'),
    enabled: bool(s, 'enabled', true),
    disabledReason: optStr(s, 'disabledReason'),
    consecutiveFailures: optNum(s, 'consecutiveFailures') ?? 0,
    lastRunAt: optStr(s, 'lastRunAt'),
    lastStatus: optStr(s, 'lastStatus'),
    nextRunAt: optStr(s, 'nextRunAt'),
    triggerEnabled: bool(s, 'triggerEnabled', false),
    triggerUrl: optStr(s, 'triggerUrl'),
    raw,
  };
}

export function parseSchedules(value: unknown): Schedule[] {
  if (!Array.isArray(value)) throw new Error('schedules: expected an array');
  return value.map(parseSchedule);
}

/** One run of a job (`GET /schedules/:id/runs`, `POST /schedules/:id/run`). */
export interface ScheduleRun {
  readonly id: string;
  readonly trigger: string;
  readonly status: string;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  readonly errorCode: string | null;
  readonly outputTail: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly raw: JsonObject;
}

export function parseScheduleRun(value: unknown): ScheduleRun {
  const raw = toJsonObject(value);
  const r = obj(raw, 'run');
  return {
    id: str(r, 'id'),
    trigger: str(r, 'trigger'),
    status: str(r, 'status'),
    exitCode: optNum(r, 'exitCode'),
    durationMs: optNum(r, 'durationMs'),
    errorCode: optStr(r, 'errorCode'),
    outputTail: optStr(r, 'outputTail'),
    startedAt: str(r, 'startedAt'),
    finishedAt: optStr(r, 'finishedAt'),
    raw,
  };
}

export function parseScheduleRuns(value: unknown): ScheduleRun[] {
  if (!Array.isArray(value)) throw new Error('runs: expected an array');
  return value.map(parseScheduleRun);
}

/** `POST /schedules/:id/trigger-token`: the raw token is in this answer only. */
export interface TriggerToken {
  readonly token: string;
  readonly triggerUrl: string;
  readonly raw: JsonObject;
}

export function parseTriggerToken(value: unknown): TriggerToken {
  const raw = toJsonObject(value);
  const t = obj(raw, 'trigger token');
  return { token: str(t, 'token'), triggerUrl: str(t, 'triggerUrl'), raw };
}

/** Five whitespace-separated fields; the API validates the rest (ranges, the 15-minute floor). */
export function hasFiveCronFields(cron: string): boolean {
  return cron.trim().split(/\s+/).length === 5;
}

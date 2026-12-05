import { toJsonObject, type JsonObject } from '../json';
import { bool, num, obj, optNum, optStr, str } from './fields';

/** Contract ServiceSpec (services v1): the same checks as the API, so a typo fails before a request. */
export const SERVICE_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const SERVICE_COMMAND_MAX_BYTES = 4096;
export const SERVICE_CWD_MAX_BYTES = 256;
export const SERVICE_RESTART_POLICIES = ['always', 'on-failure'] as const;
/** `GET .../logs?tail=` bounds in bytes (API default 65536; the machine keeps the last 256 KiB). */
export const SERVICE_LOG_TAIL_MAX = 262_144;

/** One background service of a machine (`GET /sandboxes/:id/services`). Unknown future states are shown raw. */
export interface MachineService {
  readonly name: string;
  readonly command: string;
  readonly cwd: string;
  readonly enabled: boolean;
  readonly restart: string;
  readonly state: string;
  readonly pid: number | null;
  readonly restarts: number;
  readonly lastExitCode: number | null;
  readonly lastExitSignal: string | null;
  readonly lastError: string | null;
  readonly stateSince: string | null;
  readonly raw: JsonObject;
}

export function parseMachineService(value: unknown): MachineService {
  const raw = toJsonObject(value);
  const record = obj(raw, 'service');
  return {
    name: str(record, 'name'),
    command: str(record, 'command'),
    cwd: str(record, 'cwd'),
    enabled: bool(record, 'enabled', true),
    restart: str(record, 'restart'),
    state: str(record, 'state'),
    pid: optNum(record, 'pid'),
    restarts: optNum(record, 'restarts') ?? 0,
    lastExitCode: optNum(record, 'lastExitCode'),
    lastExitSignal: optStr(record, 'lastExitSignal'),
    lastError: optStr(record, 'lastError'),
    stateSince: optStr(record, 'stateSince'),
    raw,
  };
}

export function parseMachineServices(value: unknown): MachineService[] {
  if (!Array.isArray(value)) throw new Error('services: expected an array');
  return value.map(parseMachineService);
}

/** `GET /sandboxes/:id/services/:name/logs`: the last output, kept only in the machine's memory. */
export interface ServiceLogs {
  readonly name: string;
  readonly output: string;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly raw: JsonObject;
}

export function parseServiceLogs(value: unknown): ServiceLogs {
  const raw = toJsonObject(value);
  const record = obj(raw, 'logs');
  return {
    name: str(record, 'name'),
    output: str(record, 'output'),
    bytes: num(record, 'bytes'),
    truncated: bool(record, 'truncated', false),
    raw,
  };
}

/** Contract cwd: absolute, ≤ 256 UTF-8 bytes, no NUL, no `..` component. */
export function isValidServiceCwd(cwd: string): boolean {
  if (!cwd.startsWith('/') || cwd.includes('\0')) return false;
  if (Buffer.byteLength(cwd, 'utf8') > SERVICE_CWD_MAX_BYTES) return false;
  return !cwd.split('/').includes('..');
}

/** Contract command: 1..4096 UTF-8 bytes, no NUL. */
export function isValidServiceCommand(command: string): boolean {
  if (command.trim() === '' || command.includes('\0')) return false;
  return Buffer.byteLength(command, 'utf8') <= SERVICE_COMMAND_MAX_BYTES;
}

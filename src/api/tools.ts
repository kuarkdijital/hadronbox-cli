import { toJsonObject, type JsonObject } from '../json';
import { num, obj, optStr, str } from './fields';

/** Install state of one machine tool (`GET /sandboxes/:id/tools`). Unknown future values are shown raw. */
export interface MachineTool {
  readonly id: string;
  readonly state: string;
  readonly progressPct: number;
  readonly step: string | null;
  readonly version: string | null;
  readonly errorCode: string | null;
  readonly raw: JsonObject;
}

export function parseMachineTool(value: unknown): MachineTool {
  const raw = toJsonObject(value);
  const record = obj(raw, 'tool');
  return {
    id: str(record, 'id'),
    state: str(record, 'state'),
    progressPct: record.progressPct === undefined ? 0 : num(record, 'progressPct'),
    step: optStr(record, 'step'),
    version: optStr(record, 'version'),
    errorCode: optStr(record, 'errorCode'),
    raw,
  };
}

export function parseMachineTools(value: unknown): MachineTool[] {
  if (!Array.isArray(value)) throw new Error('tools: expected an array');
  return value.map(parseMachineTool);
}

/** Same id shape the API accepts (catalogue ids; the API checks membership). */
export const TOOL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** API limit of one request (`tools` of create / add). */
export const MAX_TOOLS_PER_REQUEST = 16;

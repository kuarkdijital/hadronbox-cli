import { toJsonObject, type JsonObject } from '../json';
import { bool, num, obj, optStr, str } from './fields';

/** Preview port of a machine (`GET /sandboxes/:id/ports`). `raw` is printed as is with --json. */
export interface Port {
  readonly id: string;
  readonly port: number;
  readonly url: string;
  readonly access: string;
  readonly autoWake: boolean;
  readonly label: string | null;
  readonly blocked: boolean;
  readonly raw: JsonObject;
}

export function parsePort(value: unknown): Port {
  const raw = toJsonObject(value);
  const record = obj(raw, 'port');
  return {
    id: str(record, 'id'),
    port: num(record, 'port'),
    url: str(record, 'url'),
    access: str(record, 'access'),
    autoWake: bool(record, 'autoWake', true),
    label: optStr(record, 'label'),
    blocked: bool(record, 'blocked', false),
    raw,
  };
}

export function parsePorts(value: unknown): Port[] {
  if (!Array.isArray(value)) throw new Error('ports: expected an array');
  return value.map(parsePort);
}

/** Preview token of a private port (`POST /sandboxes/:id/ports/:portId/tokens`). */
export interface PreviewToken {
  readonly token: string;
  readonly expiresAt: string;
  readonly jti: string;
  readonly raw: JsonObject;
}

export function parsePreviewToken(value: unknown): PreviewToken {
  const raw = toJsonObject(value);
  const record = obj(raw, 'token');
  return { token: str(record, 'token'), expiresAt: str(record, 'expiresAt'), jti: str(record, 'jti'), raw };
}

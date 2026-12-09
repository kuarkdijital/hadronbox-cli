import { interpolate, localize, type Localized } from '../i18n';
import { isRecord, type JsonObject, type JsonValue } from '../json';
import { sanitizeServerText } from '../redact';
import { CliError, cliError } from './cli-error';
import { ExitCode } from './exit-codes';
import {
  API_ERROR_MESSAGES,
  CAPACITY_SHORT,
  COMMAND_BLOCKED_ADDRESS,
  COMMAND_BLOCKED_POLICY,
  COMMAND_BLOCKED_POLICY_REASONS,
  EDGE_UNAVAILABLE_SSH,
  GENERIC_PLAN_LIMIT,
  IDLE_TIMEOUT_RANGE_DETAILED,
  PLAN_LIMIT_DETAILED,
  PLAN_LIMIT_LABELS,
  PLAN_LIMIT_SIZE_DETAILED,
  PLAN_LIMIT_TAIL_SOON,
  PLAN_LIMIT_TAIL_UPGRADE,
} from './messages';

/** Panel API error body. */
export interface ApiErrorBody {
  readonly statusCode?: number;
  readonly error?: string;
  readonly code?: string;
  readonly message?: string;
  readonly details?: JsonValue;
}

const CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

function isJsonValue(value: unknown, depth = 0): value is JsonValue {
  if (depth > 8) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  if (isRecord(value)) return Object.values(value).every((item) => isJsonValue(item, depth + 1));
  return false;
}

/** Picks the known fields out of an arbitrary JSON body; returns null when it is not an error object. */
export function parseApiErrorBody(value: unknown): ApiErrorBody | null {
  if (!isRecord(value)) return null;
  const body: {
    statusCode?: number;
    error?: string;
    code?: string;
    message?: string;
    details?: JsonValue;
  } = {};
  if (typeof value.statusCode === 'number') body.statusCode = value.statusCode;
  if (typeof value.error === 'string') body.error = value.error;
  if (typeof value.code === 'string' && CODE_PATTERN.test(value.code)) body.code = value.code;
  if (typeof value.message === 'string') body.message = value.message;
  // Nest validation errors may carry `message: string[]`.
  if (Array.isArray(value.message) && value.message.every((m): m is string => typeof m === 'string')) {
    body.message = value.message.join('; ');
  }
  if (value.details !== undefined && isJsonValue(value.details)) body.details = value.details;
  return body;
}

const SIZE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * PLAN_LIMIT_SIZE details → message params, or null when they are missing or malformed (then the
 * plain PLAN_LIMIT_SIZE copy is used). Only short lowercase size names and finite positive numbers are accepted.
 */
export function sizeLimitParams(details: JsonValue | undefined): Record<string, string | number> | null {
  if (!isRecord(details)) return null;
  const { size, maxVcpu, maxMemoryMib, allowedSizes } = details;
  if (typeof size !== 'string' || !SIZE_NAME.test(size)) return null;
  if (typeof maxVcpu !== 'number' || !(maxVcpu > 0) || typeof maxMemoryMib !== 'number' || !(maxMemoryMib > 0))
    return null;
  if (!Array.isArray(allowedSizes)) return null;
  const allowed = allowedSizes.filter((s): s is string => typeof s === 'string' && SIZE_NAME.test(s)).slice(0, 8);
  return {
    size,
    maxVcpu,
    maxMemoryGib: Math.round((maxMemoryMib / 1024) * 10) / 10,
    allowed: allowed.length > 0 ? allowed.join(', ') : '-',
  };
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1e9;

/**
 * A limit error with the uniform details (`resource`, `limit`, `used`, `planBased`, `paymentsEnabled`) →
 * "<label> sınırına ulaştın (used/limit)." + a tail: "yakında" while payments are off, the plans link while they are
 * on, nothing for platform constants. Null when the details are missing / malformed (the fixed copy is used then).
 */
export function planLimitMessage(details: JsonValue | undefined): Localized | null {
  if (!isRecord(details)) return null;
  const { resource, limit, used, planBased, paymentsEnabled } = details;
  if (typeof resource !== 'string' || !isCount(limit) || !isCount(used)) return null;
  const label = PLAN_LIMIT_LABELS[resource];
  if (!label || typeof planBased !== 'boolean' || typeof paymentsEnabled !== 'boolean') return null;
  const tr = interpolate(PLAN_LIMIT_DETAILED.tr, { label: label.tr, used, limit });
  const en = interpolate(PLAN_LIMIT_DETAILED.en, { label: label.en, used, limit });
  if (!planBased) return { tr, en };
  const tail = paymentsEnabled ? PLAN_LIMIT_TAIL_UPGRADE : PLAN_LIMIT_TAIL_SOON;
  return { tr: `${tr} ${tail.tr}`, en: `${en} ${tail.en}` };
}

/** Fan-out / comparison refusal details (`requested`, `remaining`) → message, or null when they are missing. */
export function capacityShortMessage(code: string, details: JsonValue | undefined): Localized | null {
  const template = CAPACITY_SHORT[code];
  if (!template || !isRecord(details)) return null;
  const { requested, remaining, limit, used } = details;
  if (!isCount(requested) || !isCount(remaining)) return null;
  return localize(template, {
    requested,
    remaining,
    limit: isCount(limit) ? limit : '-',
    used: isCount(used) ? used : '-',
  });
}

/** IDLE_TIMEOUT_OUT_OF_RANGE details → message, or null when malformed. */
export function idleTimeoutRangeMessage(details: JsonValue | undefined): Localized | null {
  if (!isRecord(details)) return null;
  const { min, max, requested } = details;
  if (!isCount(min) || !isCount(max) || typeof requested !== 'number' || !Number.isFinite(requested)) return null;
  return localize(IDLE_TIMEOUT_RANGE_DETAILED, { min, max, requested });
}

const ADDRESS_REASONS = new Set(['loopback', 'not_allowlisted']);
const MAX_TARGET_TEXT = 120;

/**
 * COMMAND_BLOCKED details → message naming the word the scan refused (`details.target.text`, canonical host in
 * parentheses when it differs). Address refusals (`loopback`, `not_allowlisted`) add the way around (`hb sh` /
 * `hb cp` + `hb exec … -- sh betik.sh`); intentional blocks only say why. Null when the details are malformed.
 */
export function commandBlockedMessage(details: JsonValue | undefined): Localized | null {
  if (!isRecord(details) || typeof details.reason !== 'string' || !isRecord(details.target)) return null;
  const { text, host } = details.target;
  if (typeof text !== 'string' || text.trim() === '') return null;
  const shown = sanitizeServerText(text, MAX_TARGET_TEXT);
  const canonical = typeof host === 'string' ? sanitizeServerText(host, MAX_TARGET_TEXT) : '';
  if (ADDRESS_REASONS.has(details.reason)) {
    return localize(COMMAND_BLOCKED_ADDRESS, {
      text: shown,
      host: canonical && canonical !== shown ? ` (${canonical})` : '',
    });
  }
  const what = COMMAND_BLOCKED_POLICY_REASONS[details.reason];
  if (!what) return null;
  return {
    tr: interpolate(COMMAND_BLOCKED_POLICY.tr, { text: shown, what: what.tr }),
    en: interpolate(COMMAND_BLOCKED_POLICY.en, { text: shown, what: what.en }),
  };
}

/** HTTP status → CLI exit code (README "Çıkış kodları"). */
export function exitCodeForStatus(status: number): number {
  if (status === 426) return ExitCode.CLI_UPGRADE;
  if (status === 400 || status === 422) return ExitCode.USAGE;
  if (status === 401 || status === 403) return ExitCode.AUTH;
  if (status === 402) return ExitCode.PLAN_LIMIT;
  if (status === 404 || status === 410) return ExitCode.NOT_FOUND;
  if (status === 409) return ExitCode.INVALID_STATE;
  if (status === 408 || status === 429 || status === 502 || status === 503 || status === 504) {
    return ExitCode.NETWORK;
  }
  return ExitCode.GENERAL;
}

/** Code-based exit codes win over the status so the contract holds even if an endpoint picks an odd status. */
export function exitCodeForApiCode(code: string): number | undefined {
  if (code === 'VALIDATION' || code === 'COMMAND_BLOCKED') return ExitCode.USAGE;
  if (code.startsWith('PLAN_LIMIT_') || code === 'PLAN_UPGRADE_REQUIRED' || code === 'AUTO_PAUSE_REQUIRED') {
    return ExitCode.PLAN_LIMIT;
  }
  if (code === 'INVALID_STATE') return ExitCode.INVALID_STATE;
  if (code.endsWith('_NOT_FOUND') || code === 'UNKNOWN_SANDBOX') return ExitCode.NOT_FOUND;
  if (
    code === 'INVALID_API_KEY' ||
    code === 'UNAUTHENTICATED' ||
    code === 'SESSION_REQUIRED' ||
    code === 'SESSION_INVALID' ||
    code === 'TOKEN_INVALID' ||
    code === 'EMAIL_NOT_VERIFIED' ||
    code === 'NOT_A_MEMBER' ||
    code === 'ORG_REQUIRES_TWO_FACTOR' ||
    code === 'FORBIDDEN_ROLE'
  ) {
    return ExitCode.AUTH;
  }
  return undefined;
}

/** `Retry-After` in seconds (delta-seconds or HTTP date); undefined when absent or unparseable. */
export function parseRetryAfter(header: string | null | undefined, now: number = Date.now()): number | undefined {
  if (header === null || header === undefined) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

export interface ApiErrorInput {
  readonly status: number;
  readonly body: unknown;
  readonly retryAfter?: string | null;
}

/** Maps a non-2xx panel API response to a CliError with a stable code, localized message and exit code. */
export function mapApiError(input: ApiErrorInput): CliError {
  const { status } = input;
  const body = parseApiErrorBody(input.body);
  const code = body?.code;
  const serverMessage = body?.message ? sanitizeServerText(body.message) : undefined;
  const retryAfterSeconds = parseRetryAfter(input.retryAfter);

  const details: JsonObject = { httpStatus: status };
  if (code !== undefined) details.apiCode = code;
  if (retryAfterSeconds !== undefined) details.retryAfterSeconds = retryAfterSeconds;
  if (body?.details !== undefined) details.apiDetails = body.details;

  const withStatus = (error: CliError): CliError =>
    new CliError({
      code: error.code,
      exitCode: error.exitCode,
      message: error.localized,
      details,
      httpStatus: status,
    });

  if (status === 426 || code === 'CLI_UPGRADE_REQUIRED') {
    return withStatus(cliError('CLI_UPGRADE_REQUIRED'));
  }
  // Retryable codes with their own copy (SANDBOX_HOST_BUSY, TERMINAL_LIMIT_MACHINE, EDGE_UNAVAILABLE, ...) keep their
  // code and message; the exit code stays 7 like every retryable status.
  const retryableKnown =
    code !== undefined && (status === 429 || status === 502 || status === 503 || status === 504)
      ? API_ERROR_MESSAGES[code]
      : undefined;
  if (code !== undefined && retryableKnown !== undefined) {
    const sshOff = code === 'EDGE_UNAVAILABLE' && isRecord(body?.details) && body.details.feature === 'ssh';
    return new CliError({
      code,
      exitCode: ExitCode.NETWORK,
      message: sshOff ? EDGE_UNAVAILABLE_SSH : localize(retryableKnown, { detail: serverMessage ?? '-' }),
      details,
      httpStatus: status,
    });
  }
  if (status === 429) {
    const retryAfter = retryAfterSeconds ?? 30;
    return withStatus(cliError('RATE_LIMITED', { retryAfter }));
  }
  if (code === 'SANDBOX_HOST_UNAVAILABLE') {
    return withStatus(cliError('SANDBOX_HOST_UNAVAILABLE', { retryAfter: retryAfterSeconds ?? 5 }));
  }
  if (code === 'HOST_CAPACITY_EXHAUSTED') {
    return withStatus(cliError('HOST_CAPACITY_EXHAUSTED', { retryAfter: retryAfterSeconds ?? 30 }));
  }
  if (code === 'SNAPSHOTS_UNAVAILABLE') {
    return withStatus(cliError('SNAPSHOTS_UNAVAILABLE'));
  }
  if (code === 'MACHINE_IMAGE_UNAVAILABLE') {
    return withStatus(cliError('MACHINE_IMAGE_UNAVAILABLE'));
  }
  if (status === 502 || status === 503 || status === 504 || code === 'AUTH_BUSY') {
    return withStatus(cliError('SERVICE_UNAVAILABLE'));
  }

  if (code !== undefined) {
    const known = API_ERROR_MESSAGES[code];
    const sizeParams = code === 'PLAN_LIMIT_SIZE' ? sizeLimitParams(body?.details) : null;
    const limitMessage =
      code.startsWith('PLAN_LIMIT_') || code === 'PLAN_UPGRADE_REQUIRED' ? planLimitMessage(body?.details) : null;
    const capacityMessage = capacityShortMessage(code, body?.details);
    const idleMessage = code === 'IDLE_TIMEOUT_OUT_OF_RANGE' ? idleTimeoutRangeMessage(body?.details) : null;
    const blockedMessage = code === 'COMMAND_BLOCKED' ? commandBlockedMessage(body?.details) : null;
    let message: Localized;
    if (blockedMessage) {
      message = blockedMessage;
    } else if (capacityMessage) {
      message = capacityMessage;
    } else if (sizeParams) {
      message = localize(PLAN_LIMIT_SIZE_DETAILED, sizeParams);
    } else if (limitMessage) {
      message = limitMessage;
    } else if (idleMessage) {
      message = idleMessage;
    } else if (known) {
      message = localize(known, { detail: serverMessage ?? '-' });
    } else if (code.startsWith('PLAN_LIMIT_')) {
      message = GENERIC_PLAN_LIMIT;
    } else if (serverMessage) {
      message = { tr: serverMessage, en: serverMessage };
    } else {
      message = cliError('HTTP_ERROR', { status }).localized;
    }
    return new CliError({
      code,
      exitCode: exitCodeForApiCode(code) ?? exitCodeForStatus(status),
      message,
      details,
      httpStatus: status,
    });
  }

  // No stable code in the body (proxy error page, old server, …).
  if (status === 401) return withStatus(cliError('INVALID_API_KEY'));
  if (status >= 500) return withStatus(cliError('SERVER_ERROR', { status }));
  const generic = cliError('HTTP_ERROR', { status });
  return new CliError({
    code: generic.code,
    exitCode: exitCodeForStatus(status),
    message: generic.localized,
    details,
    httpStatus: status,
  });
}

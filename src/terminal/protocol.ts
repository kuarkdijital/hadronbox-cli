/**
 * `hb.term.v1`, the terminal WebSocket protocol of the edge (`wss://<edge>/v1/term`; the API gives the URL with each ticket).
 *
 * Every message is binary: one type byte + payload.
 *   client → edge: DATA (0x00, keyboard bytes, ≤ 64 KiB), RESIZE (0x01, uint16 cols + uint16 rows, big endian),
 *                  RESUME (0x05, JSON {sessionId, resumeToken, lastOffset}; first frame of a reconnect only),
 *                  ACK (0x06, uint64 output offset; after every 64 KiB received).
 *   edge → client: DATA (0x00, output bytes, ≤ 32 KiB), EXIT (0x03, JSON {code, signal}),
 *                  HELLO (0x04, JSON {sessionId, resumeToken, outOffset, user, hostname, truncated?}).
 * The single-use ticket travels only as a WebSocket subprotocol (`hb.term.v1`, `hb.tkt.<ticket>`), never in the URL.
 * Ctrl+C is the byte 0x03 inside DATA (the remote PTY turns it into SIGINT), like any other key.
 */

export const TERM_SUBPROTOCOL = 'hb.term.v1';
export const TICKET_SUBPROTOCOL_PREFIX = 'hb.tkt.';
/** 32 random bytes, base64url without padding. */
export const TICKET_RE = /^[A-Za-z0-9_-]{43}$/;
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const FrameType = {
  Data: 0x00,
  Resize: 0x01,
  Signal: 0x02,
  Exit: 0x03,
  Hello: 0x04,
  Resume: 0x05,
  Ack: 0x06,
} as const;

export const TERM_LIMITS = {
  clientDataFrameMaxBytes: 65_536,
  agentDataFrameMaxBytes: 32_768,
  frameJsonMaxBytes: 4096,
  resizeMin: 1,
  resizeMax: 1000,
  ackEveryBytes: 65_536,
} as const;

/** WebSocket close codes of the terminal connection. */
export const TermCloseCode = {
  Normal: 1000,
  GoingAway: 1001,
  Protocol: 4400,
  Unauthorized: 4401,
  NotFound: 4404,
  MaxDuration: 4408,
  MachinePaused: 4409,
  TakenOver: 4410,
  Limit: 4429,
  Internal: 4500,
  Upstream: 4502,
} as const;

export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

export interface Hello {
  readonly sessionId: string;
  readonly resumeToken: string;
  readonly outOffset: number;
  readonly user: string;
  readonly hostname: string;
  readonly truncated?: boolean;
}

export interface ExitStatus {
  readonly code: number | null;
  readonly signal: string | null;
}

export type AgentFrame =
  | { readonly type: typeof FrameType.Data; readonly data: Uint8Array }
  | { readonly type: typeof FrameType.Exit; readonly exit: ExitStatus }
  | { readonly type: typeof FrameType.Hello; readonly hello: Hello };

export type AgentDecodeResult = { ok: true; frame: AgentFrame } | { ok: false; reason: string };

/** The two `Sec-WebSocket-Protocol` values. Throws on a malformed ticket (the edge would refuse it with 4401). */
export function termSubprotocols(ticket: string): [string, string] {
  if (!TICKET_RE.test(ticket)) throw new RangeError('malformed terminal ticket');
  return [TERM_SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${ticket}`];
}

/**
 * The ticket's `wsUrl` is only opened when it is `wss://…/v1/term` without credentials, query or fragment;
 * `ws://` only when the API itself is plain http (local development). Anything else → null.
 */
export function safeTerminalWsUrl(raw: string, apiUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  let insecureOk = false;
  try {
    insecureOk = new URL(apiUrl).protocol === 'http:';
  } catch {
    insecureOk = false;
  }
  if (url.protocol !== 'wss:' && !(insecureOk && url.protocol === 'ws:')) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/v1/term') return null;
  return url.toString();
}

/** A window dimension from the local terminal, clamped into 1..1000 (80×24 when unknown). */
export function clampDimension(n: number | undefined, fallback: number): number {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(TERM_LIMITS.resizeMax, Math.max(TERM_LIMITS.resizeMin, Math.floor(n)));
}

function withType(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + payload.length);
  out[0] = type;
  out.set(payload, 1);
  return out;
}

/** DATA frames for keyboard input / pasted text; larger input is split at the 64 KiB client cap. */
export function encodeDataFrames(bytes: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += TERM_LIMITS.clientDataFrameMaxBytes) {
    frames.push(withType(FrameType.Data, bytes.subarray(i, i + TERM_LIMITS.clientDataFrameMaxBytes)));
  }
  return frames;
}

export function encodeResize(size: TerminalSize): Uint8Array {
  const valid = (n: number) => Number.isInteger(n) && n >= TERM_LIMITS.resizeMin && n <= TERM_LIMITS.resizeMax;
  if (!valid(size.cols) || !valid(size.rows)) throw new RangeError('cols/rows must be integers in 1..1000');
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, size.cols);
  view.setUint16(2, size.rows);
  return withType(FrameType.Resize, payload);
}

export function encodeAck(offset: number): Uint8Array {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('offset must be a non-negative safe integer');
  const payload = new Uint8Array(8);
  new DataView(payload.buffer).setBigUint64(0, BigInt(offset));
  return withType(FrameType.Ack, payload);
}

export function encodeResume(resume: { sessionId: string; resumeToken: string; lastOffset: number }): Uint8Array {
  if (!SESSION_ID_RE.test(resume.sessionId) || !TICKET_RE.test(resume.resumeToken)) {
    throw new RangeError('invalid RESUME');
  }
  if (!Number.isSafeInteger(resume.lastOffset) || resume.lastOffset < 0) throw new RangeError('invalid RESUME offset');
  const json = JSON.stringify({
    sessionId: resume.sessionId,
    resumeToken: resume.resumeToken,
    lastOffset: resume.lastOffset,
  });
  return withType(FrameType.Resume, new TextEncoder().encode(json));
}

function parseJson(payload: Uint8Array): Record<string, unknown> | null {
  if (payload.length > TERM_LIMITS.frameJsonMaxBytes) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const isOffset = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function parseHello(o: Record<string, unknown>): Hello | null {
  const { sessionId, resumeToken, outOffset, user, hostname, truncated } = o;
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) return null;
  if (typeof resumeToken !== 'string' || !TICKET_RE.test(resumeToken)) return null;
  if (!isOffset(outOffset) || typeof user !== 'string' || typeof hostname !== 'string') return null;
  if (truncated !== undefined && typeof truncated !== 'boolean') return null;
  return { sessionId, resumeToken, outOffset, user, hostname, ...(truncated !== undefined ? { truncated } : {}) };
}

function parseExit(o: Record<string, unknown>): ExitStatus | null {
  const { code, signal } = o;
  if (!(code === null || (typeof code === 'number' && Number.isInteger(code)))) return null;
  if (!(signal === null || typeof signal === 'string')) return null;
  return { code, signal };
}

/** One binary message from the edge. Anything else (other types, bad payloads) is reported, never written out. */
export function decodeAgentFrame(message: Uint8Array): AgentDecodeResult {
  if (message.length === 0) return { ok: false, reason: 'empty message' };
  const type = message[0];
  const payload = message.subarray(1);
  switch (type) {
    case FrameType.Data:
      if (payload.length > TERM_LIMITS.agentDataFrameMaxBytes) return { ok: false, reason: 'DATA payload too large' };
      return { ok: true, frame: { type: FrameType.Data, data: payload } };
    case FrameType.Hello: {
      const obj = parseJson(payload);
      const hello = obj && parseHello(obj);
      return hello
        ? { ok: true, frame: { type: FrameType.Hello, hello } }
        : { ok: false, reason: 'HELLO payload invalid' };
    }
    case FrameType.Exit: {
      const obj = parseJson(payload);
      const exit = obj && parseExit(obj);
      return exit ? { ok: true, frame: { type: FrameType.Exit, exit } } : { ok: false, reason: 'EXIT payload invalid' };
    }
    default:
      return { ok: false, reason: `frame type ${String(type)} not allowed from the edge` };
  }
}

/** Reconnect back-off: 0.5 → 8 s, ±20 % jitter, 120 s in total (same policy as the panel terminal). */
export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 8000;
export const RECONNECT_JITTER = 0.2;
export const RECONNECT_BUDGET_MS = 120_000;
/** `status: "waking"`: wait ≤ 20 s (1 s polls) for the machine before connecting. */
export const WAKE_WAIT_MS = 20_000;
export const WAKE_POLL_MS = 1000;

/** Delay before reconnect attempt `attempt` (0-based); `random` ∈ [0, 1). */
export function backoffDelay(attempt: number, random: number): number {
  const base = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, Math.floor(attempt)));
  const factor = 1 - RECONNECT_JITTER + 2 * RECONNECT_JITTER * Math.min(Math.max(random, 0), 1);
  return Math.round(base * factor);
}

export type LostReason = 'gave-up' | 'taken-over' | 'protocol' | 'limit' | 'unauthorized';
export type EndReason = 'closed' | 'not-found' | 'max-duration';
export type CloseAction =
  { kind: 'end'; reason: EndReason } | { kind: 'retry'; immediate: boolean } | { kind: 'lost'; reason: LostReason };

/**
 * What to do when the socket closed without an EXIT frame:
 *   - 1000 / 4404 / 4408: the session is over → no reconnect.
 *   - 1001 (edge restarting) → at once with a new ticket; 4409 (machine paused; the next ticket wakes it), 45xx,
 *     1005 / 1006 (network drop, failed upgrade) and 1011–1014 → with back-off.
 *   - 4401 → one immediate retry with a new ticket, then give up.
 *   - 4410 (taken over), 4429 (edge limit), 4400 and anything else → no reconnect.
 */
export function closeAction(code: number, unauthorizedRetried: boolean): CloseAction {
  switch (code) {
    case TermCloseCode.Normal:
      return { kind: 'end', reason: 'closed' };
    case TermCloseCode.NotFound:
      return { kind: 'end', reason: 'not-found' };
    case TermCloseCode.MaxDuration:
      return { kind: 'end', reason: 'max-duration' };
    case TermCloseCode.GoingAway:
      return { kind: 'retry', immediate: true };
    case TermCloseCode.MachinePaused:
      return { kind: 'retry', immediate: false };
    case TermCloseCode.Unauthorized:
      return unauthorizedRetried ? { kind: 'lost', reason: 'unauthorized' } : { kind: 'retry', immediate: true };
    case TermCloseCode.TakenOver:
      return { kind: 'lost', reason: 'taken-over' };
    case TermCloseCode.Limit:
      return { kind: 'lost', reason: 'limit' };
    case 1005:
    case 1006:
    case 1011:
    case 1012:
    case 1013:
    case 1014:
      return { kind: 'retry', immediate: false };
    default:
      if (code >= 4500 && code <= 4599) return { kind: 'retry', immediate: false };
      return { kind: 'lost', reason: 'protocol' };
  }
}

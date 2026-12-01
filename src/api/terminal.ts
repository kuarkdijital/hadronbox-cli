import { apiPath, type ApiClient } from '../http/client';
import { SESSION_ID_RE, TICKET_RE, type TerminalSize } from '../terminal/protocol';
import { bool, obj, optNum, str } from './fields';

/**
 * Terminal session routes of the panel API (scope `machines:exec`):
 *   - POST /sandboxes/:id/terminal-sessions {cols, rows, term, command?, clientKind: 'cli'} → new session + ticket;
 *   - POST /terminal-sessions/:id/tickets {cols, rows} → a new single-use ticket for the caller's own session;
 *   - DELETE /terminal-sessions/:id → 204 (ended, or already ended).
 * A paused machine is resumed by the API first (`status: "waking"`).
 */
export interface TerminalTicket {
  readonly sessionId: string;
  /** Single-use, 60 s. Only ever sent as the `hb.tkt.<ticket>` subprotocol; never printed, never stored. */
  readonly ticket: string;
  readonly wsUrl: string;
  readonly status: 'running' | 'waking';
  /** true → RESUME must be the first frame on the new connection. */
  readonly resume: boolean;
}

/** Terminal types the API accepts; anything else in $TERM is sent as xterm-256color. */
export const TERMINAL_TERMS = ['xterm-256color', 'xterm', 'screen-256color', 'tmux-256color', 'vt100'] as const;

export function terminalTerm(term: string | undefined): string {
  return term !== undefined && (TERMINAL_TERMS as readonly string[]).includes(term) ? term : 'xterm-256color';
}

export function parseTerminalTicket(value: unknown): TerminalTicket {
  const record = obj(value, 'terminal ticket');
  const sessionId = str(record, 'sessionId');
  const ticket = str(record, 'ticket');
  const status = str(record, 'status');
  if (!SESSION_ID_RE.test(sessionId)) throw new Error('sessionId: unexpected format');
  if (!TICKET_RE.test(ticket)) throw new Error('ticket: unexpected format');
  if (status !== 'running' && status !== 'waking') throw new Error('status: expected running or waking');
  optNum(record, 'expiresIn');
  return { sessionId, ticket, wsUrl: str(record, 'wsUrl'), status, resume: bool(record, 'resume', false) };
}

export function openTerminalSession(
  api: ApiClient,
  sandboxId: string,
  input: { size: TerminalSize; term: string; command?: string },
): Promise<TerminalTicket> {
  return api.post(apiPath`/sandboxes/${sandboxId}/terminal-sessions`, parseTerminalTicket, {
    body: {
      cols: input.size.cols,
      rows: input.size.rows,
      term: input.term,
      clientKind: 'cli',
      ...(input.command === undefined ? {} : { command: input.command }),
    },
  });
}

export function issueTerminalTicket(api: ApiClient, sessionId: string, size: TerminalSize): Promise<TerminalTicket> {
  return api.post(apiPath`/terminal-sessions/${sessionId}/tickets`, parseTerminalTicket, {
    body: { cols: size.cols, rows: size.rows },
  });
}

export async function endTerminalSession(api: ApiClient, sessionId: string): Promise<void> {
  await api.delete(apiPath`/terminal-sessions/${sessionId}`, () => undefined, { timeoutMs: 5000 });
}

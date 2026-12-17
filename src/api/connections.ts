import type { ApiClient } from '../http/client';
import { toJsonObject, type JsonObject } from '../json';
import { obj, optStr, str } from './fields';

/**
 * Personal connections to outside accounts (today: the Claude Code sign-in):
 *   - GET    /connections                (account:read)       → the caller's own connections in the key's organization;
 *   - POST   /connections/claude/start   (connections:write)  → { authorizeUrl, expiresAt } (Anthropic's sign-in page);
 *   - POST   /connections/claude/finish  (connections:write)  { code: "<code>#<state>" } → the connection;
 *   - DELETE /connections/claude         (connections:write)  → 204.
 * No answer ever carries a token.
 */

export interface Connection {
  readonly id: string;
  readonly provider: string;
  /** `active` or `needs_reauth` (the provider refused to renew the sign-in; connect again). */
  readonly status: string;
  readonly accountEmail: string | null;
  readonly connectedAt: string;
  readonly lastRefreshAt: string | null;
  readonly raw: JsonObject;
}

export interface ClaudeSignInStart {
  readonly authorizeUrl: string;
  readonly expiresAt: string;
}

/** Upper bound of the pasted `code#state` (the API refuses more). */
export const CLAUDE_PASTE_MAX = 2048;

export function parseConnection(value: unknown): Connection {
  const raw = toJsonObject(value);
  const record = obj(raw, 'connection');
  return {
    id: str(record, 'id'),
    provider: str(record, 'provider'),
    status: str(record, 'status'),
    accountEmail: optStr(record, 'accountEmail'),
    connectedAt: str(record, 'connectedAt'),
    lastRefreshAt: optStr(record, 'lastRefreshAt'),
    raw,
  };
}

function parseConnections(value: unknown): Connection[] {
  if (!Array.isArray(value)) throw new Error('connections: expected an array');
  return value.map(parseConnection);
}

/** Only an https sign-in URL is shown to the user (it is opened in a browser). */
export function parseClaudeSignInStart(value: unknown): ClaudeSignInStart {
  const record = obj(value, 'sign-in');
  const authorizeUrl = str(record, 'authorizeUrl');
  if (!authorizeUrl.startsWith('https://')) throw new Error('authorizeUrl: expected an https URL');
  return { authorizeUrl, expiresAt: str(record, 'expiresAt') };
}

export function listConnections(api: ApiClient): Promise<Connection[]> {
  return api.get('/connections', parseConnections);
}

export function startClaudeConnection(api: ApiClient): Promise<ClaudeSignInStart> {
  return api.post('/connections/claude/start', parseClaudeSignInStart, { body: {} });
}

export function finishClaudeConnection(api: ApiClient, code: string): Promise<Connection> {
  return api.post('/connections/claude/finish', parseConnection, { body: { code } });
}

export async function disconnectClaude(api: ApiClient): Promise<void> {
  await api.delete('/connections/claude', () => undefined);
}

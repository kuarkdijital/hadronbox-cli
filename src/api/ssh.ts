import { apiPath, type ApiClient } from '../http/client';
import { toJsonObject, type JsonObject } from '../json';
import { parsePublicKeyLine } from '../ssh/openssh-key';
import { TICKET_RE } from '../terminal/protocol';
import { bool, obj, optNum, str } from './fields';

/**
 * SSH routes of the panel API:
 *   - GET  /sandboxes/:id/ssh          (machines:read)  → { enabled, user, port, hostKey | null };
 *   - POST /sandboxes/:id/ssh/session  (machines:exec)  { wake?: 'auto' | 'never' } → single-use 60 s ticket;
 *   - GET / POST / DELETE /ssh-keys    (read / exec / exec) → the caller's own public keys.
 * The host key is fixed for the life of the machine; the CLI pins it in ~/.hb/ssh/known_hosts.
 */

export interface SshHostKey {
  readonly type: string;
  /** `ssh-ed25519 <base64>` */
  readonly publicKey: string;
  readonly fingerprintSha256: string;
}

export interface SshInfo {
  readonly enabled: boolean;
  readonly user: string;
  readonly port: number;
  readonly hostKey: SshHostKey | null;
}

export interface SshTicket {
  readonly sessionId: string;
  /** Single-use, 60 s. Only ever sent as the `hb.tkt.<ticket>` subprotocol; never printed, never stored. */
  readonly ticket: string;
  readonly wsUrl: string;
  readonly status: 'running' | 'waking';
  readonly hostKey: SshHostKey;
}

export interface SshKey {
  readonly id: string;
  readonly name: string;
  readonly keyType: string;
  readonly publicKey: string;
  readonly fingerprintSha256: string;
  readonly createdAt: string;
  readonly raw: JsonObject;
}

const SESSION_ID_RE = /^ssh_[A-Za-z0-9-]{1,64}$/;
const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;

/**
 * Host key as the API sends it. The fingerprint is recomputed from the key itself and must match the one sent:
 * the CLI compares fingerprints it computed, never only a string it was given.
 */
export function parseHostKey(value: unknown): SshHostKey {
  const record = obj(value, 'hostKey');
  const publicKey = str(record, 'publicKey');
  const fingerprintSha256 = str(record, 'fingerprintSha256');
  const parsed = parsePublicKeyLine(publicKey);
  if (parsed === null || parsed.type !== 'ssh-ed25519') throw new Error('hostKey.publicKey: expected an ed25519 key');
  if (!FINGERPRINT_RE.test(fingerprintSha256) || parsed.fingerprint !== fingerprintSha256) {
    throw new Error('hostKey.fingerprintSha256: does not match the key');
  }
  return { type: parsed.type, publicKey: parsed.key, fingerprintSha256 };
}

export function parseSshInfo(value: unknown): SshInfo {
  const record = obj(value, 'ssh');
  const hostKey = record.hostKey === null || record.hostKey === undefined ? null : parseHostKey(record.hostKey);
  return {
    enabled: bool(record, 'enabled'),
    user: str(record, 'user'),
    port: optNum(record, 'port') ?? 22,
    hostKey,
  };
}

export function parseSshTicket(value: unknown): SshTicket {
  const record = obj(value, 'ssh session');
  const sessionId = str(record, 'sessionId');
  const ticket = str(record, 'ticket');
  const status = str(record, 'status');
  if (!SESSION_ID_RE.test(sessionId)) throw new Error('sessionId: unexpected format');
  if (!TICKET_RE.test(ticket)) throw new Error('ticket: unexpected format');
  if (status !== 'running' && status !== 'waking') throw new Error('status: expected running or waking');
  return { sessionId, ticket, wsUrl: str(record, 'wsUrl'), status, hostKey: parseHostKey(record.hostKey) };
}

export function parseSshKey(value: unknown): SshKey {
  const raw = toJsonObject(value);
  const record = obj(raw, 'ssh key');
  return {
    id: str(record, 'id'),
    name: str(record, 'name'),
    keyType: str(record, 'keyType'),
    publicKey: str(record, 'publicKey'),
    fingerprintSha256: str(record, 'fingerprintSha256'),
    createdAt: str(record, 'createdAt'),
    raw,
  };
}

function parseSshKeys(value: unknown): SshKey[] {
  if (!Array.isArray(value)) throw new Error('ssh keys: expected an array');
  return value.map(parseSshKey);
}

export function getSshInfo(api: ApiClient, sandboxId: string): Promise<SshInfo> {
  return api.get(apiPath`/sandboxes/${sandboxId}/ssh`, parseSshInfo);
}

export function openSshSession(
  api: ApiClient,
  sandboxId: string,
  wake: 'auto' | 'never',
  signal?: AbortSignal,
): Promise<SshTicket> {
  return api.post(apiPath`/sandboxes/${sandboxId}/ssh/session`, parseSshTicket, {
    body: { wake },
    ...(signal === undefined ? {} : { signal }),
  });
}

export function listSshKeys(api: ApiClient): Promise<SshKey[]> {
  return api.get('/ssh-keys', parseSshKeys);
}

export function createSshKey(api: ApiClient, input: { name: string; publicKey: string }): Promise<SshKey> {
  return api.post('/ssh-keys', parseSshKey, { body: { name: input.name, publicKey: input.publicKey } });
}

export async function deleteSshKey(api: ApiClient, id: string): Promise<void> {
  await api.delete(apiPath`/ssh-keys/${id}`, () => undefined);
}

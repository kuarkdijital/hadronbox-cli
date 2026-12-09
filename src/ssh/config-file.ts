import path from 'node:path';
import { parsePublicKeyLine } from './openssh-key';

/**
 * Files of the SSH setup (`hb ssh-config`), all under `~/.hb/ssh/` (`%USERPROFILE%\.hb\ssh\` on Windows):
 *   - `config`: one explicit `Host hb-<name>` block per machine (VS Code lists no wildcard hosts), written whole by
 *     the CLI; the user's `~/.ssh/config` only gets one `Include` line, with consent;
 *   - `known_hosts`: the pinned machine host keys under the alias `hb-<machine id>` (`HostKeyAlias`), so a rename
 *     does not break the entry; `StrictHostKeyChecking yes` (no trust on first use: the root of trust is the API's TLS);
 *   - `id_ed25519` / `id_ed25519.pub`: the key the CLI made and registered (`IdentitiesOnly yes`).
 */

export interface SshPaths {
  readonly dir: string;
  readonly config: string;
  readonly knownHosts: string;
  readonly identity: string;
  readonly identityPub: string;
  /** The user's own `~/.ssh/config`. */
  readonly userConfig: string;
  /** `Include` argument for `~/.ssh/config` (tilde form, expanded by ssh on every platform). */
  readonly includeArg: string;
}

export function sshPaths(homedir: string, platform: NodeJS.Platform): SshPaths {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dir = p.join(homedir, '.hb', 'ssh');
  return {
    dir,
    config: p.join(dir, 'config'),
    knownHosts: p.join(dir, 'known_hosts'),
    identity: p.join(dir, 'id_ed25519'),
    identityPub: p.join(dir, 'id_ed25519.pub'),
    userConfig: p.join(homedir, '.ssh', 'config'),
    includeArg: '~/.hb/ssh/config',
  };
}

/**
 * Values from the API that end up in `~/.hb/ssh/config` and `known_hosts` (security review L7). They are written
 * unquoted, so each is checked against a strict pattern first: a name, id or key with a space, a line break or any
 * other character could otherwise add ssh_config keywords (e.g. a second `ProxyCommand`) or known_hosts entries.
 *   - machine name: the API's `MACHINE_NAME_PATTERN` (`[a-z0-9][a-z0-9-]`), length relaxed to 1–63;
 *   - machine id: the API's id parameter pattern (`[A-Za-z0-9_-]{1,64}`);
 *   - host key: exactly `ssh-ed25519 <base64>` of a 32-byte key (the API only makes ed25519 host keys), no comment.
 */
export const SSH_MACHINE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const SSH_SANDBOX_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SSH_HOST_KEY_RE = /^ssh-ed25519 [A-Za-z0-9+/]{68}$/;

export type SshServerField = 'name' | 'sandboxId' | 'hostKey';

export class InvalidSshValueError extends Error {
  constructor(readonly field: SshServerField) {
    super(`invalid ${field} for the ssh config`);
    this.name = 'InvalidSshValueError';
  }
}

export function assertMachineName(name: string): string {
  if (!SSH_MACHINE_NAME_RE.test(name)) throw new InvalidSshValueError('name');
  return name;
}

export function assertSandboxId(sandboxId: string): string {
  if (!SSH_SANDBOX_ID_RE.test(sandboxId)) throw new InvalidSshValueError('sandboxId');
  return sandboxId;
}

/** The host key as written to known_hosts (`ssh-ed25519 <base64>`); anything else throws. */
export function assertHostKey(publicKey: string): string {
  const parsed = SSH_HOST_KEY_RE.test(publicKey) ? parsePublicKeyLine(publicKey) : null;
  if (parsed === null || parsed.type !== 'ssh-ed25519' || parsed.comment !== null || parsed.blob.length !== 51) {
    throw new InvalidSshValueError('hostKey');
  }
  return parsed.key;
}

/** `Host` alias of a machine in the generated config (`assertMachineName`: needs no quoting). */
export function hostAlias(machineName: string): string {
  return `hb-${assertMachineName(machineName)}`;
}

/** `HostKeyAlias` of a machine: bound to the id, so a rename keeps the pinned key. */
export function hostKeyAlias(sandboxId: string): string {
  return `hb-${assertSandboxId(sandboxId)}`;
}

export class UnquotablePathError extends Error {
  constructor(readonly value: string) {
    super('path cannot be written into an ssh config');
    this.name = 'UnquotablePathError';
  }
}

/** ssh expands `%x` tokens in ProxyCommand, IdentityFile, UserKnownHostsFile: a literal % is written %%. */
function escapePercent(value: string): string {
  return value.replace(/%/g, '%%');
}

function assertSingleLine(value: string): void {
  if (/[\r\n\0]/.test(value)) throw new UnquotablePathError(value);
}

/**
 * One ProxyCommand word. POSIX: ssh runs the command with `/bin/sh -c`, so the word is double-quoted with `\`, `"`,
 * `$` and backquote escaped. Windows: OpenSSH for Windows starts it with CreateProcess (no shell), so the word is
 * double-quoted as is; a `"` cannot be quoted there and is refused.
 */
export function proxyWord(value: string, platform: NodeJS.Platform): string {
  assertSingleLine(value);
  if (platform === 'win32') {
    if (value.includes('"')) throw new UnquotablePathError(value);
    return `"${escapePercent(value)}"`;
  }
  return `"${escapePercent(value).replace(/[\\"$`]/g, (c) => `\\${c}`)}"`;
}

/**
 * A file path argument of an ssh_config keyword (IdentityFile, UserKnownHostsFile): double-quoted. ssh's argument
 * splitter turns `\\` and `\"` into one character, so Windows paths are written with forward slashes (OpenSSH for
 * Windows accepts them) and a `"` is refused.
 */
export function configPathArg(value: string, platform: NodeJS.Platform): string {
  assertSingleLine(value);
  if (value.includes('"')) throw new UnquotablePathError(value);
  const normalised = platform === 'win32' ? value.replace(/\\/g, '/') : value;
  if (platform !== 'win32' && normalised.includes('\\')) throw new UnquotablePathError(value);
  return `"${escapePercent(normalised)}"`;
}

/** How to start this CLI from the ProxyCommand: absolute node + script (an IDE started from the Dock has no nvm PATH). */
export interface SelfCommand {
  readonly node: string;
  readonly script: string;
}

export interface ConfigMachine {
  readonly sandboxId: string;
  readonly name: string;
}

export interface RenderInput {
  readonly machines: readonly ConfigMachine[];
  readonly self: SelfCommand;
  readonly paths: SshPaths;
  readonly platform: NodeJS.Platform;
  /** Non-default profile: the ProxyCommand passes `--profile` (an IDE does not see HADRONBOX_PROFILE). */
  readonly profile: string | null;
}

const HEADER = [
  '# hadronbox: written by `hb ssh-config`; your changes here are overwritten.',
  '# Use it with `ssh -F <this file> hb-<machine>` or through one `Include` line in ~/.ssh/config.',
];
const MACHINE_MARK = '# hb machine ';

function proxyCommand(input: RenderInput, sandboxId: string): string {
  const words = [proxyWord(input.self.node, input.platform), proxyWord(input.self.script, input.platform)];
  if (input.profile !== null) words.push('--profile', proxyWord(input.profile, input.platform));
  words.push('ssh-proxy', assertSandboxId(sandboxId));
  return words.join(' ');
}

export function renderHostBlock(input: RenderInput, machine: ConfigMachine): string {
  const { paths, platform } = input;
  return [
    `${MACHINE_MARK}${assertSandboxId(machine.sandboxId)}`,
    `Host ${hostAlias(machine.name)}`,
    `  HostName ${hostKeyAlias(machine.sandboxId)}`,
    `  User sandbox`,
    `  ProxyCommand ${proxyCommand(input, machine.sandboxId)}`,
    `  HostKeyAlias ${hostKeyAlias(machine.sandboxId)}`,
    `  IdentityFile ${configPathArg(paths.identity, platform)}`,
    `  IdentitiesOnly yes`,
    `  UserKnownHostsFile ${configPathArg(paths.knownHosts, platform)}`,
    `  StrictHostKeyChecking yes`,
    `  ServerAliveInterval 30`,
    `  ForwardAgent no`,
    `  ForwardX11 no`,
  ].join('\n');
}

/** The whole `~/.hb/ssh/config`, machines sorted by name. */
export function renderSshConfig(input: RenderInput): string {
  const machines = [...input.machines].sort((a, b) => a.name.localeCompare(b.name));
  const blocks = machines.map((machine) => renderHostBlock(input, machine));
  return `${[...HEADER, '', ...blocks.flatMap((block) => [block, ''])].join('\n').replace(/\n+$/, '')}\n`;
}

/** Machine ids (with names) in a config this CLI wrote, to keep other machines when one machine is refreshed. */
export function machinesInConfig(text: string): ConfigMachine[] {
  const out: ConfigMachine[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!line.startsWith(MACHINE_MARK)) continue;
    const sandboxId = line.slice(MACHINE_MARK.length).trim();
    const host = /^Host hb-(\S+)$/.exec((lines[i + 1] ?? '').trim());
    const name = host?.[1];
    if (SSH_SANDBOX_ID_RE.test(sandboxId) && name !== undefined && SSH_MACHINE_NAME_RE.test(name)) {
      out.push({ sandboxId, name });
    }
  }
  return out;
}

export interface KnownHost {
  readonly sandboxId: string;
  /** `ssh-ed25519 <base64>` */
  readonly key: string;
}

/** Pinned host key lines `hb-<id> <type> <base64>`, sorted by id. */
export function renderKnownHosts(entries: readonly KnownHost[]): string {
  return entries
    .slice()
    .sort((a, b) => a.sandboxId.localeCompare(b.sandboxId))
    .map((entry) => `${hostKeyAlias(entry.sandboxId)} ${assertHostKey(entry.key)}\n`)
    .join('');
}

/** Parses our known_hosts file; lines that are not `hb-<id> ssh-ed25519 <key>` (strict, as written) are dropped. */
export function parseKnownHosts(text: string): KnownHost[] {
  const out: KnownHost[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const match = /^hb-(\S+)\s+(.+)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined || !SSH_SANDBOX_ID_RE.test(match[1])) continue;
    let key: string;
    try {
      key = assertHostKey(match[2]);
    } catch {
      continue;
    }
    out.push({ sandboxId: match[1], key });
  }
  return out;
}

/** The pinned fingerprint of one machine, or null when the file has no entry for it. */
export function pinnedFingerprint(knownHostsText: string, sandboxId: string): string | null {
  const entry = parseKnownHosts(knownHostsText).find((e) => e.sandboxId === sandboxId);
  if (entry === undefined) return null;
  return parsePublicKeyLine(entry.key)?.fingerprint ?? null;
}

const INCLUDE_RE = /^\s*include\s+(.*)$/i;

/** True when `~/.ssh/config` already includes our config (any spelling of the path ending in .hb/ssh/config). */
export function hasHbInclude(userConfig: string): boolean {
  return userConfig.split(/\r?\n/).some((line) => {
    const match = INCLUDE_RE.exec(line);
    if (match?.[1] === undefined) return false;
    return match[1]
      .split(/\s+/)
      .map((word) => word.replace(/^"|"$/g, '').replace(/\\/g, '/'))
      .some((word) => /(?:^|\/)\.hb\/ssh\/config$/.test(word));
  });
}

/**
 * `~/.ssh/config` with our `Include` line first (an Include after a `Host` line would only apply inside that block).
 * Idempotent: returns null when the line is already there. Keeps the file's line endings; nothing else changes.
 */
export function withHbInclude(userConfig: string, includeArg: string): string | null {
  if (hasHbInclude(userConfig)) return null;
  const eol = userConfig.includes('\r\n') ? '\r\n' : '\n';
  const bom = userConfig.startsWith('﻿') ? '﻿' : '';
  const rest = bom === '' ? userConfig : userConfig.slice(1);
  const line = `Include ${includeArg}`;
  if (rest.trim() === '') return `${bom}${line}${eol}`;
  return `${bom}${line}${eol}${eol}${rest}`;
}

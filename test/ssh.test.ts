import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SshTicket } from '../src/api/ssh';
import { proxyOutcomeResult } from '../src/commands/ssh';
import { publicKeyFromText } from '../src/commands/ssh-keys';
import { mapApiError } from '../src/errors/api-error-map';
import type { FetchLike } from '../src/http/client';
import {
  assertHostKey,
  assertMachineName,
  assertSandboxId,
  configPathArg,
  hasHbInclude,
  InvalidSshValueError,
  machinesInConfig,
  parseKnownHosts,
  pinnedFingerprint,
  proxyWord,
  renderKnownHosts,
  renderSshConfig,
  sshPaths,
  UnquotablePathError,
  withHbInclude,
} from '../src/ssh/config-file';
import {
  encodeOpenSshPrivateKey,
  fingerprintSha256,
  generateEd25519KeyPair,
  looksLikePrivateKey,
  parsePublicKeyLine,
} from '../src/ssh/openssh-key';
import { safeSshWsUrl, SshProxyDriver, type ProxyOutcome, type ProxyStdio } from '../src/ssh/proxy';
import type { SshSystem } from '../src/ssh/system';
import type { SocketFactory, SocketLike } from '../src/terminal/io';
import { fakeMachine, toResponse } from './fake-api';
import { TEST_KEY, jsonResponse, runCli, type RunResult } from './helpers';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const TICKET = 'T'.repeat(43);
const TICKET2 = 'U'.repeat(43);
const machine = fakeMachine({ name: 'web' });
const HOST = generateEd25519KeyPair('host');
const HOST_KEY = parsePublicKeyLine(HOST.publicLine)!;
const OTHER_HOST = parsePublicKeyLine(generateEd25519KeyPair('other').publicLine)!;

const hasSshKeygen = spawnSync('ssh-keygen', ['-?'], { stdio: 'ignore' }).error === undefined;

const dirs: string[] = [];
async function tempHome(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'hb-ssh-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

// ------------------------------------------------------------------------------------------------ fakes

class FakeSocket implements SocketLike {
  binaryType = 'blob';
  readyState = 0;
  bufferedAmount = 0;
  sent: Uint8Array[] = [];
  closedWith: number | undefined;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}
  send(data: Uint8Array): void {
    this.sent.push(new Uint8Array(data));
  }
  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ code: code ?? 1000 }), 0);
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  serverSend(text: string): void {
    this.onmessage?.({ data: encoder.encode(text).buffer });
  }
  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  get sentText(): string {
    return this.sent.map((chunk) => decoder.decode(chunk)).join('');
  }
}

class FakeStdio implements ProxyStdio {
  private dataListener: ((chunk: Uint8Array) => void) | null = null;
  private endListener: (() => void) | null = null;
  private signalListener: ((signal: 'SIGTERM' | 'SIGHUP') => void) | null = null;
  written: Uint8Array[] = [];
  paused = false;
  onData(listener: (chunk: Uint8Array) => void) {
    this.dataListener = listener;
    return () => {
      this.dataListener = null;
    };
  }
  onEnd(listener: () => void) {
    this.endListener = listener;
    return () => {
      this.endListener = null;
    };
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
  write(chunk: Uint8Array) {
    this.written.push(new Uint8Array(chunk));
  }
  onSignal(listener: (signal: 'SIGTERM' | 'SIGHUP') => void) {
    this.signalListener = listener;
    return () => {
      this.signalListener = null;
    };
  }
  push(text: string) {
    this.dataListener?.(encoder.encode(text));
  }
  end() {
    this.endListener?.();
  }
  signal(signal: 'SIGTERM' | 'SIGHUP') {
    this.signalListener?.(signal);
  }
  get writtenText(): string {
    return this.written.map((chunk) => decoder.decode(chunk)).join('');
  }
}

async function waitFor<T>(get: () => T | undefined | false, label = 'condition'): Promise<T> {
  for (let i = 0; i < 400; i += 1) {
    const value = get();
    if (value !== undefined && value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function ticket(overrides: Partial<SshTicket> = {}): SshTicket {
  return {
    sessionId: 'ssh_00000000-0000-4000-8000-000000000001',
    ticket: TICKET,
    wsUrl: 'wss://edge.test/v1/ssh',
    status: 'running',
    hostKey: { type: 'ssh-ed25519', publicKey: HOST_KEY.key, fingerprintSha256: HOST_KEY.fingerprint },
    ...overrides,
  };
}

function ticketBody(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      sessionId: 'ssh_00000000-0000-4000-8000-000000000001',
      ticket: TICKET,
      wsUrl: 'wss://edge.test/v1/ssh',
      expiresIn: 60,
      status: 'running',
      user: 'sandbox',
      hostKey: { type: 'ssh-ed25519', publicKey: HOST_KEY.key, fingerprintSha256: HOST_KEY.fingerprint },
      ...overrides,
    },
  };
}

function apiError(
  status: number,
  code: string,
  details?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return jsonResponse(
    status,
    { statusCode: status, error: 'Error', code, message: 'x', ...(details ? { details } : {}) },
    headers,
  );
}

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function fakeApi(route: (call: Call) => Response | undefined): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.pathname,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    const routed = route(call);
    if (routed) return Promise.resolve(routed);
    if (call.method === 'GET' && url.pathname === '/sandboxes') {
      return Promise.resolve(
        jsonResponse(200, {
          data: [toResponse(machine)],
          pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
        }),
      );
    }
    if (call.method === 'GET' && url.pathname === `/sandboxes/${machine.sandboxId}`) {
      return Promise.resolve(jsonResponse(200, { data: toResponse(machine) }));
    }
    return Promise.resolve(apiError(404, 'NOT_FOUND'));
  };
  return { fetch, calls };
}

function system(overrides: Partial<SshSystem> = {}): SshSystem {
  return {
    stdio: null,
    spawnInteractive: () => Promise.resolve({ code: 0, signal: null }),
    self: { node: '/usr/local/bin/node', script: '/usr/local/lib/node_modules/hadronbox/dist/cli.js' },
    hostname: 'laptop',
    now: Date.now,
    sleep: () => Promise.resolve(),
    ...overrides,
  };
}

function env(extra: Record<string, string> = {}) {
  return { HADRONBOX_CONFIG_DIR: '/nonexistent/hb', HADRONBOX_API_KEY: TEST_KEY, ...extra };
}

async function pinHostKey(home: string, key = HOST_KEY.key): Promise<void> {
  const dir = path.join(home, '.hb', 'ssh');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'known_hosts');
  await writeFile(file, `hb-${machine.sandboxId} ${key}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
}

// ------------------------------------------------------------------------------------------------ key format

describe('OpenSSH key format (Node crypto)', () => {
  it('writes a public line whose fingerprint matches the blob, and an armoured openssh-key-v1 private key', () => {
    const pair = generateEd25519KeyPair('hb@laptop');
    const parsed = parsePublicKeyLine(pair.publicLine);
    expect(parsed).not.toBeNull();
    expect(parsed!.type).toBe('ssh-ed25519');
    expect(parsed!.comment).toBe('hb@laptop');
    expect(parsed!.fingerprint).toBe(pair.fingerprint);
    expect(pair.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(looksLikePrivateKey(pair.privatePem)).toBe(true);
    const lines = pair.privatePem.trim().split('\n');
    const body = Buffer.from(lines.slice(1, -1).join(''), 'base64');
    expect(body.subarray(0, 15).toString('latin1')).toBe('openssh-key-v1\0');
    expect(lines.slice(1, -1).every((line) => line.length <= 70)).toBe(true);
  });

  it('pads the private section to 8 bytes with 1, 2, 3, … and repeats the check integer', () => {
    const seed = Buffer.alloc(32, 7);
    const pub = Buffer.alloc(32, 9);
    const pem = encodeOpenSshPrivateKey(seed, pub, 'abc', 0x01020304);
    const body = Buffer.from(pem.trim().split('\n').slice(1, -1).join(''), 'base64');
    // magic(15) + "none"(8) + "none"(8) + ""(4) + nkeys(4) + public blob string(4 + 51)
    let at = 15 + 8 + 8 + 4 + 4 + 4 + 51;
    const privLength = body.readUInt32BE(at);
    at += 4;
    expect(privLength % 8).toBe(0);
    expect(body.readUInt32BE(at)).toBe(0x01020304);
    expect(body.readUInt32BE(at + 4)).toBe(0x01020304);
    const priv = body.subarray(at, at + privLength);
    const tail = priv.subarray(priv.length - (privLength - (8 + 15 + 36 + 68 + 7)));
    expect([...tail]).toEqual(Array.from({ length: tail.length }, (_, i) => i + 1));
  });

  it.skipIf(!hasSshKeygen)('ssh-keygen reads the private key back to the same public key and fingerprint', async () => {
    const home = await tempHome();
    const pair = generateEd25519KeyPair('cross-check');
    const file = path.join(home, 'id_ed25519');
    await writeFile(file, pair.privatePem, { mode: 0o600 });
    const derived = spawnSync('ssh-keygen', ['-y', '-f', file], { encoding: 'utf8' });
    expect(derived.status).toBe(0);
    expect(parsePublicKeyLine(derived.stdout)!.key).toBe(parsePublicKeyLine(pair.publicLine)!.key);
    await writeFile(`${file}.pub`, pair.publicLine);
    const listed = spawnSync('ssh-keygen', ['-l', '-f', `${file}.pub`], { encoding: 'utf8' });
    expect(listed.stdout).toContain(pair.fingerprint);
  });

  it('parses only single OpenSSH public key lines; refuses options, private keys and a mislabelled blob', () => {
    expect(parsePublicKeyLine(`${HOST_KEY.key} a comment with spaces`)!.comment).toBe('a comment with spaces');
    expect(parsePublicKeyLine(`restrict ${HOST_KEY.key}`)).toBeNull();
    expect(parsePublicKeyLine(`${HOST_KEY.key}\n${HOST_KEY.key}`)).toBeNull();
    expect(parsePublicKeyLine(`ssh-rsa ${HOST_KEY.key.split(' ')[1]}`)).toBeNull();
    expect(parsePublicKeyLine('ssh-ed25519 !!!')).toBeNull();
    expect(fingerprintSha256(HOST_KEY.blob)).toBe(HOST_KEY.fingerprint);
    expect(() => publicKeyFromText(HOST.privatePem)).toThrow(expect.objectContaining({ code: 'SSH_KEY_FILE_PRIVATE' }));
    expect(() => publicKeyFromText(`${HOST_KEY.key}\n${OTHER_HOST.key}\n`)).toThrow(
      expect.objectContaining({ code: 'SSH_KEY_FILE_INVALID' }),
    );
    expect(publicKeyFromText(`# mine\n\n${HOST_KEY.key} me\n`).fingerprint).toBe(HOST_KEY.fingerprint);
  });
});

// ------------------------------------------------------------------------------------------------ config files

describe('ssh config generator', () => {
  const posix = sshPaths('/home/test/Ayşe Yılmaz', 'linux');
  const win = sshPaths('C:\\Users\\example\\Ayşe Yılmaz', 'win32');
  const self = { node: '/usr/local/node 22/bin/node', script: '/home/test/Ayşe Yılmaz/.npm/lib/hadronbox/dist/cli.js' };

  it('POSIX: one Host block per machine with absolute node + script, pinned alias and strict checking', () => {
    const text = renderSshConfig({
      machines: [
        { sandboxId: 'sbx_b', name: 'web' },
        { sandboxId: 'sbx_a', name: 'api' },
      ],
      self,
      paths: posix,
      platform: 'linux',
      profile: null,
    });
    expect(text.indexOf('Host hb-api')).toBeLessThan(text.indexOf('Host hb-web'));
    expect(text).toContain(
      '  ProxyCommand "/usr/local/node 22/bin/node" "/home/test/Ayşe Yılmaz/.npm/lib/hadronbox/dist/cli.js" ssh-proxy sbx_b',
    );
    expect(text).toContain('  HostKeyAlias hb-sbx_b');
    expect(text).toContain('  User sandbox');
    expect(text).toContain('  IdentityFile "/home/test/Ayşe Yılmaz/.hb/ssh/id_ed25519"');
    expect(text).toContain('  IdentitiesOnly yes');
    expect(text).toContain('  UserKnownHostsFile "/home/test/Ayşe Yılmaz/.hb/ssh/known_hosts"');
    expect(text).toContain('  StrictHostKeyChecking yes');
    expect(text).toContain('  ServerAliveInterval 30');
    expect(text).toContain('  ForwardAgent no');
    expect(text).not.toContain('Host *');
    expect(machinesInConfig(text)).toEqual([
      { sandboxId: 'sbx_a', name: 'api' },
      { sandboxId: 'sbx_b', name: 'web' },
    ]);
  });

  it('Windows: backslash paths in ProxyCommand (no shell), forward slashes in file keywords, %% for %', () => {
    const text = renderSshConfig({
      machines: [{ sandboxId: 'sbx_a', name: 'web' }],
      self: {
        node: 'C:\\Program Files\\nodejs\\node.exe',
        script: 'C:\\Users\\example\\Ayşe Yılmaz\\AppData\\Roaming\\npm\\node_modules\\hadronbox\\dist\\cli.js',
      },
      paths: win,
      platform: 'win32',
      profile: 'iş',
    });
    expect(text).toContain(
      '  ProxyCommand "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\example\\Ayşe Yılmaz\\AppData\\Roaming\\npm\\node_modules\\hadronbox\\dist\\cli.js" --profile "iş" ssh-proxy sbx_a',
    );
    expect(text).toContain('  IdentityFile "C:/Users/example/Ayşe Yılmaz/.hb/ssh/id_ed25519"');
    expect(text).toContain('  UserKnownHostsFile "C:/Users/example/Ayşe Yılmaz/.hb/ssh/known_hosts"');
    expect(proxyWord('C:\\100%\\node.exe', 'win32')).toBe('"C:\\100%%\\node.exe"');
    expect(win.userConfig).toBe('C:\\Users\\example\\Ayşe Yılmaz\\.ssh\\config');
  });

  it('quotes shell metacharacters on POSIX and refuses what cannot be quoted', () => {
    expect(proxyWord('/a/$HOME/`x`/"q"\\', 'linux')).toBe('"/a/\\$HOME/\\`x\\`/\\"q\\"\\\\"');
    expect(proxyWord('/a/50%/b', 'linux')).toBe('"/a/50%%/b"');
    expect(() => proxyWord('C:\\a"b', 'win32')).toThrow(UnquotablePathError);
    expect(() => proxyWord('/a\nb', 'linux')).toThrow(UnquotablePathError);
    expect(() => configPathArg('/a"b', 'linux')).toThrow(UnquotablePathError);
    expect(() => configPathArg('/a\\b', 'linux')).toThrow(UnquotablePathError);
  });

  it('adds exactly one Include line at the top of ~/.ssh/config, keeps the rest and its line endings, idempotent', () => {
    const original = 'Host github.com\n  User git\n';
    const once = withHbInclude(original, '~/.hb/ssh/config')!;
    expect(once).toBe('Include ~/.hb/ssh/config\n\nHost github.com\n  User git\n');
    expect(withHbInclude(once, '~/.hb/ssh/config')).toBeNull();
    expect(withHbInclude('', '~/.hb/ssh/config')).toBe('Include ~/.hb/ssh/config\n');
    const crlf = withHbInclude('Host a\r\n  User b\r\n', '~/.hb/ssh/config')!;
    expect(crlf).toBe('Include ~/.hb/ssh/config\r\n\r\nHost a\r\n  User b\r\n');
    expect(hasHbInclude('  include "C:\\Users\\a\\.hb\\ssh\\config"\n')).toBe(true);
    expect(hasHbInclude('Include ~/.ssh/other ~/.hb/ssh/config\n')).toBe(true);
    expect(hasHbInclude('# Include ~/.hb/ssh/config\n')).toBe(false);
    expect(hasHbInclude('Include ~/.hb/ssh/config.bak\n')).toBe(false);
  });

  it('known_hosts: pinned entries under the id alias; the fingerprint is computed from the stored key', () => {
    const text = renderKnownHosts([
      { sandboxId: 'sbx_b', key: OTHER_HOST.key },
      { sandboxId: 'sbx_a', key: HOST_KEY.key },
    ]);
    expect(text.split('\n')[0]).toBe(`hb-sbx_a ${HOST_KEY.key}`);
    expect(parseKnownHosts(`${text}garbage line\n`)).toHaveLength(2);
    expect(pinnedFingerprint(text, 'sbx_a')).toBe(HOST_KEY.fingerprint);
    expect(pinnedFingerprint(text, 'sbx_c')).toBeNull();
  });

  it('strict patterns for server values (review L7): name, id and host key that could inject config are refused', () => {
    const render = (machine: { sandboxId: string; name: string }) =>
      renderSshConfig({ machines: [machine], self, paths: posix, platform: 'linux', profile: null });
    for (const name of ['web\n  ProxyCommand evil', 'web evil', 'Web', '-web', 'web%h', '', 'a'.repeat(64)]) {
      expect(() => render({ sandboxId: 'sbx_a', name })).toThrow(InvalidSshValueError);
      expect(() => assertMachineName(name)).toThrow(InvalidSshValueError);
    }
    for (const sandboxId of ['sbx_a\nHost *', 'sbx a', 'sbx_a;id', '../x', '', 'x'.repeat(65)]) {
      expect(() => render({ sandboxId, name: 'web' })).toThrow(InvalidSshValueError);
      expect(() => renderKnownHosts([{ sandboxId, key: HOST_KEY.key }])).toThrow(InvalidSshValueError);
    }
    expect(render({ sandboxId: 'sbx_00000000-0000-4000-8000-000000000001', name: 'a' })).toContain('Host hb-a');
    expect(assertSandboxId('sbx_AZaz09-_')).toBe('sbx_AZaz09-_');

    const [type, base64] = HOST_KEY.key.split(' ') as [string, string];
    const badKeys = [
      `${HOST_KEY.key}\nhb-sbx_x ${OTHER_HOST.key}`,
      `${HOST_KEY.key} comment`,
      ` ${HOST_KEY.key}`,
      `ssh-rsa ${base64}`,
      `${type} ${base64.slice(0, -4)}`,
      `${type}  ${base64}`,
      'ssh-ed25519 !!!',
    ];
    for (const key of badKeys) {
      expect(() => assertHostKey(key)).toThrow(InvalidSshValueError);
      expect(() => renderKnownHosts([{ sandboxId: 'sbx_a', key }])).toThrow(InvalidSshValueError);
    }
    expect(assertHostKey(HOST_KEY.key)).toBe(HOST_KEY.key);
    // Our own files: entries that do not match are dropped when read back, never rewritten.
    expect(parseKnownHosts(`hb-sbx;a ${HOST_KEY.key}\nhb-sbx_b ${HOST_KEY.key} c\nhb-sbx_c ${HOST_KEY.key}\n`)).toEqual(
      [{ sandboxId: 'sbx_c', key: HOST_KEY.key }],
    );
    expect(machinesInConfig('# hb machine sbx a\nHost hb-web\n# hb machine sbx_b\nHost hb-Web x\n')).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------ proxy driver

function startDriver(options: { issueTicket?: () => Promise<SshTicket>; deadline?: number; first?: SshTicket } = {}) {
  const stdio = new FakeStdio();
  const sockets: FakeSocket[] = [];
  const createSocket: SocketFactory = (url, protocols) => {
    const socket = new FakeSocket(url, protocols);
    sockets.push(socket);
    return socket;
  };
  const driver = new SshProxyDriver(
    {
      stdio,
      createSocket,
      apiUrl: 'https://api.hadronbox.tr',
      issueTicket: options.issueTicket ?? (() => Promise.resolve(ticket({ ticket: TICKET2 }))),
      retryDeadline: options.deadline ?? Date.now() + 60_000,
      sleep: () => Promise.resolve(),
    },
    options.first ?? ticket(),
  );
  const result: Promise<ProxyOutcome> = driver.run();
  return { stdio, sockets, result };
}

describe('ssh-proxy driver', () => {
  it('carries bytes both ways unchanged; stdin EOF closes the socket (1000) and ends with 0', async () => {
    const { stdio, sockets, result } = startDriver();
    const socket = await waitFor(() => sockets[0], 'socket');
    expect(socket.url).toBe('wss://edge.test/v1/ssh');
    expect(socket.protocols).toEqual(['hb.ssh.v1', `hb.tkt.${TICKET}`]);
    stdio.push('SSH-2.0-OpenSSH_9.6\r\n');
    expect(socket.sent).toHaveLength(0);
    socket.open();
    expect(socket.sentText).toBe('SSH-2.0-OpenSSH_9.6\r\n');
    socket.serverSend('SSH-2.0-OpenSSH_9.6 server\r\n');
    stdio.push('\u0000\u0001binary');
    expect(socket.sentText).toBe('SSH-2.0-OpenSSH_9.6\r\n\u0000\u0001binary');
    expect(stdio.writtenText).toBe('SSH-2.0-OpenSSH_9.6 server\r\n');
    stdio.end();
    expect(await result).toEqual({ kind: 'closed' });
    expect(socket.closedWith).toBe(1000);
    expect(proxyOutcomeResult({ kind: 'closed' })).toBe(0);
  });

  it('4408 after data ends the proxy (ssh / the editor reconnects with a new ticket); no retry here', async () => {
    let issued = 0;
    const { sockets, result } = startDriver({
      issueTicket: () => {
        issued += 1;
        return Promise.resolve(ticket());
      },
    });
    const socket = await waitFor(() => sockets[0]);
    socket.open();
    socket.serverSend('SSH-2.0-server\r\n');
    socket.serverClose(4408);
    const outcome = await result;
    expect(outcome).toEqual({ kind: 'close', code: 4408, afterData: true });
    expect(issued).toBe(0);
    expect(proxyOutcomeResult(outcome)).toMatchObject({ code: 'SSH_MAX_DURATION', exitCode: 7 });
  });

  it('before the first server byte a transient close (4503) gets a new ticket and the client bytes are replayed', async () => {
    const { stdio, sockets, result } = startDriver();
    const first = await waitFor(() => sockets[0]);
    first.open();
    stdio.push('SSH-2.0-client\r\n');
    stdio.push('KEXINIT');
    first.serverClose(4503);
    const second = await waitFor(() => sockets[1], 'second socket');
    expect(second.protocols).toEqual(['hb.ssh.v1', `hb.tkt.${TICKET2}`]);
    second.open();
    expect(second.sentText).toBe('SSH-2.0-client\r\nKEXINIT');
    second.serverSend('SSH-2.0-server\r\n');
    second.serverClose(4503);
    const outcome = await result;
    expect(outcome).toEqual({ kind: 'close', code: 4503, afterData: true });
    expect(proxyOutcomeResult(outcome)).toMatchObject({ code: 'SSH_NOT_SUPPORTED', exitCode: 6 });
  });

  it('a permanent close before data (4401 after its retry budget, 4429) is reported, not retried', async () => {
    const { sockets, result } = startDriver({ deadline: Date.now() - 1 });
    const socket = await waitFor(() => sockets[0]);
    socket.serverClose(4503);
    expect(await result).toEqual({ kind: 'close', code: 4503, afterData: false });
    const limited = startDriver();
    (await waitFor(() => limited.sockets[0])).serverClose(4429);
    const outcome = await limited.result;
    expect(outcome).toEqual({ kind: 'close', code: 4429, afterData: false });
    expect(proxyOutcomeResult(outcome)).toMatchObject({ code: 'SSH_CONNECTION_LIMIT' });
    expect(proxyOutcomeResult({ kind: 'close', code: 4401, afterData: false })).toMatchObject({ exitCode: 3 });
    expect(proxyOutcomeResult({ kind: 'close', code: 1006, afterData: true })).toMatchObject({
      code: 'SSH_CONNECTION_LOST',
      exitCode: 7,
    });
  });

  it('a failing ticket for the retry ends with that error (e.g. host key mismatch)', async () => {
    const mismatch = new Error('mismatch');
    const { sockets, result } = startDriver({ issueTicket: () => Promise.reject(mismatch) });
    (await waitFor(() => sockets[0])).serverClose(1006);
    expect(await result).toEqual({ kind: 'ticket-error', error: mismatch });
  });

  it('refuses a wsUrl that is not wss://…/v1/ssh without query; pauses stdin under backpressure', async () => {
    expect(safeSshWsUrl('wss://edge.test/v1/ssh', 'https://api.hadronbox.tr')).toBe('wss://edge.test/v1/ssh');
    expect(safeSshWsUrl('ws://edge.test/v1/ssh', 'https://api.hadronbox.tr')).toBeNull();
    expect(safeSshWsUrl('wss://edge.test/v1/term', 'https://api.hadronbox.tr')).toBeNull();
    expect(safeSshWsUrl('wss://edge.test/v1/ssh?t=1', 'https://api.hadronbox.tr')).toBeNull();
    const bad = startDriver({ first: ticket({ wsUrl: 'wss://evil.test/v1/ssh#x' }) });
    expect(await bad.result).toEqual({ kind: 'bad-url' });
    expect(bad.sockets).toHaveLength(0);

    const { stdio, sockets, result } = startDriver();
    const socket = await waitFor(() => sockets[0]);
    socket.open();
    socket.bufferedAmount = 2 * 1024 * 1024;
    stdio.push('x');
    expect(stdio.paused).toBe(true);
    socket.bufferedAmount = 0;
    await waitFor(() => !stdio.paused, 'resume');
    stdio.signal('SIGTERM');
    expect(await result).toEqual({ kind: 'signal', signal: 'SIGTERM' });
  });
});

// ------------------------------------------------------------------------------------------------ commands

describe('hb ssh-proxy', () => {
  function startProxy(
    home: string,
    route: (call: Call) => Response | undefined,
    extraEnv: Record<string, string> = {},
  ) {
    const stdio = new FakeStdio();
    const sockets: FakeSocket[] = [];
    const { fetch, calls } = fakeApi(route);
    const result: Promise<RunResult> = runCli(['ssh-proxy', machine.sandboxId], {
      env: env(extraEnv),
      homedir: home,
      fetch,
      createSocket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket;
      },
      ssh: system({ stdio }),
    });
    return { stdio, sockets, calls, result };
  }

  it('checks the pinned host key, asks for a ticket (wake auto) and bridges; stdout carries only SSH bytes', async () => {
    const home = await tempHome();
    await pinHostKey(home);
    const { stdio, sockets, calls, result } = startProxy(home, (call) =>
      call.method === 'POST' && call.path === `/sandboxes/${machine.sandboxId}/ssh/session`
        ? jsonResponse(201, ticketBody())
        : undefined,
    );
    const socket = await waitFor(() => sockets[0]);
    socket.open();
    socket.serverSend('SSH-2.0-server\r\n');
    stdio.end();
    const done = await result;
    expect(done).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(stdio.writtenText).toBe('SSH-2.0-server\r\n');
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', `/sandboxes/${machine.sandboxId}/ssh/session`, { wake: 'auto' }],
    ]);
  });

  it('host key mismatch: no socket, one stderr line, exit 1', async () => {
    const home = await tempHome();
    await pinHostKey(home, OTHER_HOST.key);
    const { sockets, result } = startProxy(home, (call) =>
      call.method === 'POST' ? jsonResponse(201, ticketBody()) : undefined,
    );
    const done = await result;
    expect(sockets).toHaveLength(0);
    expect(done.code).toBe(1);
    expect(done.stdout).toBe('');
    expect(done.stderr.trim().split('\n')).toHaveLength(1);
    expect(done.stderr).toMatch(/^hb ssh-proxy: .*uyuşmuyor.*\[SSH_HOST_KEY_MISMATCH\]\n$/);
  });

  it('no pinned entry: refuses before any API call and points to hb ssh-config', async () => {
    const home = await tempHome();
    const { calls, result } = startProxy(home, () => undefined);
    const done = await result;
    expect(calls).toEqual([]);
    expect(done.code).toBe(1);
    expect(done.stderr).toContain('hb ssh-config --machine');
    expect(done.stderr).toContain('[SSH_HOST_KEY_UNKNOWN]');
  });

  it('SSH switched off (503 EDGE_UNAVAILABLE, feature ssh): one clear line in Turkish or English, exit 7', async () => {
    const home = await tempHome();
    await pinHostKey(home);
    const route = (call: Call) =>
      call.method === 'POST' ? apiError(503, 'EDGE_UNAVAILABLE', { feature: 'ssh' }) : undefined;
    const tr = await startProxy(home, route).result;
    expect(tr.code).toBe(7);
    expect(tr.stderr).toBe(
      'hb ssh-proxy: SSH erişimi şu an kapalı; daha sonra tekrar dene. Terminal için: hb sh <ad> [EDGE_UNAVAILABLE]\n',
    );
    const en = await startProxy(home, route, { HADRONBOX_LANG: 'en' }).result;
    expect(en.stderr).toBe(
      'hb ssh-proxy: SSH access is switched off right now; try again later. For a terminal use: hb sh <name> [EDGE_UNAVAILABLE]\n',
    );
  });

  it('503 SSH_NOT_READY is retried (Retry-After) until a ticket comes', async () => {
    const home = await tempHome();
    await pinHostKey(home);
    let attempts = 0;
    const { sockets, stdio, result } = startProxy(home, (call) => {
      if (call.method !== 'POST') return undefined;
      attempts += 1;
      return attempts < 3
        ? apiError(503, 'SSH_NOT_READY', undefined, { 'retry-after': '5' })
        : jsonResponse(201, ticketBody());
    });
    (await waitFor(() => sockets[0])).open();
    stdio.end();
    expect((await result).code).toBe(0);
    expect(attempts).toBe(3);
  });

  it('refuses to run on a terminal (it is a ProxyCommand)', async () => {
    const home = await tempHome();
    const done = await runCli(['ssh-proxy', 'web'], {
      env: env(),
      homedir: home,
      ssh: system({ stdio: new FakeStdio() }),
      stdinIsTTY: true,
    });
    expect(done.code).toBe(2);
    expect(done.stderr).toContain('[SSH_PROXY_NEEDS_PIPE]');
  });
});

describe('hb ssh-config', () => {
  function keysApi(state: { keys: Record<string, unknown>[]; enabled?: boolean; hostKey?: string }) {
    return (call: Call): Response | undefined => {
      if (call.method === 'GET' && call.path === `/sandboxes/${machine.sandboxId}/ssh`) {
        return state.enabled === false
          ? jsonResponse(200, { data: { enabled: false, user: 'sandbox', port: 22, hostKey: null } })
          : jsonResponse(200, {
              data: {
                enabled: true,
                user: 'sandbox',
                port: 22,
                hostKey: {
                  type: 'ssh-ed25519',
                  publicKey: state.hostKey ?? HOST_KEY.key,
                  fingerprintSha256: HOST_KEY.fingerprint,
                },
              },
            });
      }
      if (call.method === 'GET' && call.path === '/ssh-keys') return jsonResponse(200, { data: state.keys });
      if (call.method === 'POST' && call.path === '/ssh-keys') {
        const body = call.body as { name: string; publicKey: string };
        const parsed = parsePublicKeyLine(body.publicKey)!;
        const created = {
          id: `ssk_${String(state.keys.length + 1).padStart(32, '0')}`,
          name: body.name,
          keyType: parsed.type,
          publicKey: parsed.key,
          fingerprintSha256: parsed.fingerprint,
          createdAt: '2026-12-07T00:00:00.000Z',
        };
        state.keys.push(created);
        return jsonResponse(201, { data: created });
      }
      return undefined;
    };
  }

  it('creates and registers a key, pins host keys, writes Host blocks; --write adds the Include once (idempotent)', async () => {
    const home = await tempHome();
    const userConfig = path.join(home, '.ssh', 'config');
    await mkdir(path.dirname(userConfig), { recursive: true, mode: 0o700 });
    await writeFile(userConfig, 'Host github.com\n  User git\n', { mode: 0o600 });
    const state = { keys: [] as Record<string, unknown>[] };
    const { fetch, calls } = fakeApi(keysApi(state));
    const first = await runCli(['ssh-config', '--write', '--yes', '--json'], {
      env: env(),
      homedir: home,
      fetch,
      ssh: system(),
    });
    expect(first.code).toBe(0);
    const json = JSON.parse(first.stdout) as {
      include: string;
      key: { created: boolean; registered: boolean };
      hosts: { host: string }[];
    };
    expect(json.include).toBe('added');
    expect(json.key).toMatchObject({ created: true, registered: true });
    expect(json.hosts.map((h) => h.host)).toEqual(['hb-web']);
    expect(first.stderr).toContain('HADRONBOX_API_KEY');

    const sshDir = path.join(home, '.hb', 'ssh');
    const privateKey = path.join(sshDir, 'id_ed25519');
    expect((await stat(privateKey)).mode & 0o777).toBe(0o600);
    expect((await stat(sshDir)).mode & 0o777).toBe(0o700);
    const pub = parsePublicKeyLine(await readFile(`${privateKey}.pub`, 'utf8'))!;
    expect(state.keys).toHaveLength(1);
    expect(state.keys[0]).toMatchObject({ name: 'hb (laptop)', fingerprintSha256: pub.fingerprint });
    expect(await readFile(path.join(sshDir, 'known_hosts'), 'utf8')).toBe(`hb-${machine.sandboxId} ${HOST_KEY.key}\n`);
    const config = await readFile(path.join(sshDir, 'config'), 'utf8');
    expect(config).toContain('Host hb-web');
    expect(config).toContain(`ssh-proxy ${machine.sandboxId}`);
    expect(await readFile(userConfig, 'utf8')).toBe('Include ~/.hb/ssh/config\n\nHost github.com\n  User git\n');

    const second = await runCli(['ssh-config', '--write', '--json'], {
      env: env(),
      homedir: home,
      fetch,
      ssh: system(),
    });
    expect(second.code).toBe(0);
    expect(JSON.parse(second.stdout)).toMatchObject({ include: 'present', key: { created: false, registered: false } });
    expect(await readFile(userConfig, 'utf8')).toBe('Include ~/.hb/ssh/config\n\nHost github.com\n  User git\n');
    expect(state.keys).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('--write without --yes and without a terminal asks for confirmation (exit 2); nothing written to ~/.ssh/config', async () => {
    const home = await tempHome();
    const { fetch } = fakeApi(keysApi({ keys: [] }));
    const done = await runCli(['ssh-config', '--write'], { env: env(), homedir: home, fetch, ssh: system() });
    expect(done.code).toBe(2);
    expect(done.stderr).toContain('CONFIRMATION_REQUIRED');
    await expect(stat(path.join(home, '.ssh', 'config'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('a host key outside the strict ed25519 shape → SSH_INVALID_SERVER_VALUE, no file written (review L7)', async () => {
    const home = await tempHome();
    // Passes the response parser (type label matches) but is not a 32-byte ed25519 key.
    const label = Buffer.from('ssh-ed25519');
    const head = Buffer.alloc(4);
    head.writeUInt32BE(label.length);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(40);
    const blob = Buffer.concat([head, label, len, Buffer.alloc(40, 7)]);
    const odd = parsePublicKeyLine(`ssh-ed25519 ${blob.toString('base64')}`)!;
    const { fetch } = fakeApi((call) => {
      if (call.method === 'GET' && call.path === `/sandboxes/${machine.sandboxId}/ssh`) {
        return jsonResponse(200, {
          data: {
            enabled: true,
            user: 'sandbox',
            port: 22,
            hostKey: { type: 'ssh-ed25519', publicKey: odd.key, fingerprintSha256: odd.fingerprint },
          },
        });
      }
      return keysApi({ keys: [] })(call);
    });
    const done = await runCli(['ssh-config'], { env: env(), homedir: home, fetch, ssh: system() });
    expect(done.code).toBe(1);
    expect(done.stderr).toContain('kod: SSH_INVALID_SERVER_VALUE');
    expect(done.stderr).toContain('hostKey');
    await expect(stat(path.join(home, '.hb', 'ssh', 'known_hosts'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.join(home, '.hb', 'ssh', 'config'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('SSH switched off: EDGE_UNAVAILABLE with the SSH message, no key is created', async () => {
    const home = await tempHome();
    const { fetch } = fakeApi(keysApi({ keys: [], enabled: false }));
    const done = await runCli(['ssh-config'], { env: env(), homedir: home, fetch, ssh: system() });
    expect(done.code).toBe(7);
    expect(done.stderr).toContain('SSH erişimi şu an kapalı');
    await expect(stat(path.join(home, '.hb', 'ssh', 'id_ed25519'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('hb ssh', () => {
  it('refreshes the entry, then runs the system ssh with -F and the host alias; exit code is ssh’s', async () => {
    const home = await tempHome();
    const state = { keys: [] as Record<string, unknown>[] };
    const spawned: { file: string; args: readonly string[] }[] = [];
    const { fetch } = fakeApi((call) => {
      if (call.method === 'GET' && call.path === `/sandboxes/${machine.sandboxId}/ssh`) {
        return jsonResponse(200, {
          data: {
            enabled: true,
            user: 'sandbox',
            port: 22,
            hostKey: { type: 'ssh-ed25519', publicKey: HOST_KEY.key, fingerprintSha256: HOST_KEY.fingerprint },
          },
        });
      }
      if (call.method === 'GET' && call.path === '/ssh-keys') return jsonResponse(200, { data: state.keys });
      if (call.method === 'POST' && call.path === '/ssh-keys') {
        const body = call.body as { publicKey: string };
        const parsed = parsePublicKeyLine(body.publicKey)!;
        return jsonResponse(201, {
          data: {
            id: 'ssk_1',
            name: 'x',
            keyType: parsed.type,
            publicKey: parsed.key,
            fingerprintSha256: parsed.fingerprint,
            createdAt: '2026-12-07T00:00:00.000Z',
          },
        });
      }
      return undefined;
    });
    const done = await runCli(['ssh', 'web', '--', 'uname', '-a'], {
      env: env(),
      homedir: home,
      fetch,
      ssh: system({
        spawnInteractive: (file, args) => {
          spawned.push({ file, args });
          return Promise.resolve({ code: 3, signal: null });
        },
      }),
    });
    expect(done.code).toBe(3);
    expect(spawned).toEqual([
      { file: 'ssh', args: ['-F', path.join(home, '.hb', 'ssh', 'config'), '--', 'hb-web', 'uname', '-a'] },
    ]);
  });

  it('no ssh client → SSH_CLIENT_NOT_FOUND, exit 125 (CLI-side failure)', async () => {
    const home = await tempHome();
    const { fetch } = fakeApi((call) => {
      if (call.path === `/sandboxes/${machine.sandboxId}/ssh`) {
        return jsonResponse(200, {
          data: {
            enabled: true,
            user: 'sandbox',
            port: 22,
            hostKey: { type: 'ssh-ed25519', publicKey: HOST_KEY.key, fingerprintSha256: HOST_KEY.fingerprint },
          },
        });
      }
      if (call.method === 'GET' && call.path === '/ssh-keys') return jsonResponse(200, { data: [] });
      if (call.method === 'POST' && call.path === '/ssh-keys') return apiError(409, 'SSH_KEY_DUPLICATE');
      return undefined;
    });
    const missing = Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' });
    const done = await runCli(['ssh', 'web'], {
      env: env(),
      homedir: home,
      fetch,
      ssh: system({ spawnInteractive: () => Promise.reject(missing) }),
    });
    expect(done.code).toBe(125);
    expect(done.stderr).toContain('SSH_CLIENT_NOT_FOUND');
  });
});

describe('hb ssh-keys', () => {
  const key = {
    id: 'ssk_00000000000000000000000000000001',
    name: 'iş bilgisayarı',
    keyType: 'ssh-ed25519',
    publicKey: HOST_KEY.key,
    fingerprintSha256: HOST_KEY.fingerprint,
    createdAt: '2026-12-07T00:00:00.000Z',
  };

  it('ls prints a table; --json the raw list', async () => {
    const { fetch } = fakeApi((call) => (call.path === '/ssh-keys' ? jsonResponse(200, { data: [key] }) : undefined));
    const human = await runCli(['ssh-keys', 'ls'], { env: env(), fetch });
    expect(human.code).toBe(0);
    expect(human.stdout).toContain('iş bilgisayarı');
    expect(human.stdout).toContain(HOST_KEY.fingerprint);
    const json = await runCli(['ssh-keys', 'ls', '--json'], { env: env(), fetch });
    expect(JSON.parse(json.stdout)).toEqual([key]);
  });

  it('add sends the key without its comment and names it after the comment; a private key is never sent', async () => {
    const home = await tempHome();
    const pubFile = path.join(home, 'id.pub');
    await writeFile(pubFile, `${OTHER_HOST.key} ayse@laptop\n`);
    const privFile = path.join(home, 'id');
    await writeFile(privFile, HOST.privatePem, { mode: 0o600 });
    const { fetch, calls } = fakeApi((call) =>
      call.method === 'POST' && call.path === '/ssh-keys'
        ? jsonResponse(201, { data: { ...key, name: 'ayse@laptop' } })
        : undefined,
    );
    const added = await runCli(['ssh-keys', 'add', pubFile], { env: env(), homedir: home, fetch });
    expect(added.code).toBe(0);
    expect(calls[0]?.body).toEqual({ name: 'ayse@laptop', publicKey: OTHER_HOST.key });
    const refused = await runCli(['ssh-keys', 'add', privFile], { env: env(), homedir: home, fetch });
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('SSH_KEY_FILE_PRIVATE');
    expect(calls).toHaveLength(1);
  });

  it('rm by name asks first (CONFIRMATION_REQUIRED without a terminal); --yes deletes by id', async () => {
    const { fetch, calls } = fakeApi((call) => {
      if (call.path === '/ssh-keys') return jsonResponse(200, { data: [key] });
      if (call.method === 'DELETE') return new Response(null, { status: 204 });
      return undefined;
    });
    const asked = await runCli(['ssh-keys', 'rm', 'iş bilgisayarı'], { env: env(), fetch });
    expect(asked.code).toBe(2);
    const removed = await runCli(['ssh-keys', 'rm', 'iş bilgisayarı', '--yes'], { env: env(), fetch });
    expect(removed.code).toBe(0);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([`/ssh-keys/${key.id}`]);
    const missing = await runCli(['ssh-keys', 'rm', 'yok', '--yes'], { env: env(), fetch });
    expect(missing.code).toBe(4);
    expect(missing.stderr).toContain('SSH_KEY_NOT_FOUND');
  });
});

describe('API errors for SSH', () => {
  it('503 EDGE_UNAVAILABLE with feature ssh gets the SSH copy; other features keep the terminal copy', () => {
    const ssh = mapApiError({
      status: 503,
      body: { statusCode: 503, code: 'EDGE_UNAVAILABLE', message: 'x', details: { feature: 'ssh' } },
    });
    expect(ssh).toMatchObject({ code: 'EDGE_UNAVAILABLE', exitCode: 7 });
    expect(ssh.messageIn('tr')).toContain('SSH erişimi şu an kapalı');
    const term = mapApiError({ status: 503, body: { statusCode: 503, code: 'EDGE_UNAVAILABLE', message: 'x' } });
    expect(term.messageIn('tr')).toContain('önizleme portları');
  });
});

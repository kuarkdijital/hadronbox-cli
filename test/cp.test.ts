import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseRemoteSpec, workspaceRelative } from '../src/commands/cp';
import type { FetchLike } from '../src/http/client';
import { fakeMachine, toResponse } from './fake-api';
import { TEST_KEY, jsonResponse, runCli, type RunResult } from './helpers';

interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Headers;
  body: unknown;
  raw: Uint8Array | undefined;
}

const BINARY = new Uint8Array([0, 1, 2, 255, 10, 92, 110, 13]);
const RAW_PATH = (id: string) => `/sandboxes/${id}/files/raw`;

function fakeFetch(
  machine: ReturnType<typeof fakeMachine>,
  route: (call: Call) => Response | undefined,
): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      raw: init.body instanceof Uint8Array ? init.body : undefined,
    };
    calls.push(call);
    if (call.method === 'GET' && url.pathname === '/sandboxes') {
      return Promise.resolve(
        jsonResponse(200, {
          data: [toResponse(machine)],
          pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
          quota: { used: 1, limit: 2 },
        }),
      );
    }
    return Promise.resolve(
      route(call) ?? jsonResponse(404, { statusCode: 404, error: 'Not Found', code: 'NOT_FOUND', message: 'x' }),
    );
  };
  return { fetch, calls };
}

function hb(argv: string[], fetch: FetchLike): Promise<RunResult> {
  return runCli(argv, {
    env: {
      HADRONBOX_CONFIG_DIR: '/nonexistent/hb',
      HADRONBOX_API_KEY: TEST_KEY,
      HADRONBOX_API_URL: 'https://api.test',
    },
    fetch,
  });
}

const isDirectory = () =>
  jsonResponse(400, {
    statusCode: 400,
    error: 'Bad Request',
    code: 'VALIDATION',
    message: 'Path is a directory',
    details: { reason: 'is_directory' },
  });

function sse(frames: string): Response {
  return new Response(frames, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', 'x-sse-data-encoding': 'json' },
  });
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hb-cp-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('remote path parsing', () => {
  it('machine:path forms; local paths (./a:b, C:\\x, /abs) are not remote', () => {
    expect(parseRemoteSpec('web:src/a.txt')).toEqual({ ref: 'web', path: 'src/a.txt', isDirHint: false });
    expect(parseRemoteSpec('web:')).toEqual({ ref: 'web', path: '', isDirHint: true });
    expect(parseRemoteSpec('web:/workspace/out/')).toEqual({ ref: 'web', path: 'out', isDirHint: true });
    expect(parseRemoteSpec('./web:a')).toBeNull();
    expect(parseRemoteSpec('C:\\proje\\a.txt')).toBeNull();
    expect(parseRemoteSpec('/tmp/a')).toBeNull();
    expect(parseRemoteSpec('a.txt')).toBeNull();
  });

  it('stays inside /workspace', () => {
    expect(workspaceRelative('./x/./y/')).toBe('x/y');
    expect(() => workspaceRelative('~/x')).toThrow();
    expect(workspaceRelative('/workspace')).toBe('');
    expect(() => workspaceRelative('/etc/passwd')).toThrow();
    expect(() => workspaceRelative('../x')).toThrow();
    expect(() => workspaceRelative('a/../../x')).toThrow();
  });
});

describe('hb cp — files', () => {
  it('uploads the exact bytes as application/octet-stream into a directory given with a trailing slash', async () => {
    const machine = fakeMachine({ name: 'web' });
    const local = join(dir, 'data.bin');
    writeFileSync(local, BINARY);
    const { fetch, calls } = fakeFetch(machine, (call) =>
      call.method === 'PUT' && call.path === RAW_PATH(machine.sandboxId)
        ? jsonResponse(200, { data: { path: call.query.path, bytesWritten: BINARY.length } })
        : undefined,
    );
    const result = await hb(['cp', local, 'web:src/', '--json'], fetch);
    expect(result.code).toBe(0);
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.query.path).toBe('src/data.bin');
    expect(put?.headers.get('content-type')).toBe('application/octet-stream');
    expect(Buffer.from(put?.raw ?? []).equals(Buffer.from(BINARY))).toBe(true);
    expect(JSON.parse(result.stdout)).toMatchObject({
      direction: 'upload',
      machine: 'web',
      remotePath: '/workspace/src/data.bin',
      bytes: BINARY.length,
    });
  });

  it('an existing remote directory without a trailing slash receives the file (one retry)', async () => {
    const machine = fakeMachine({ name: 'web' });
    const local = join(dir, 'a.txt');
    writeFileSync(local, 'x');
    const { fetch, calls } = fakeFetch(machine, (call) => {
      if (call.method !== 'PUT') return undefined;
      return call.query.path === 'src'
        ? isDirectory()
        : jsonResponse(200, { data: { path: call.query.path, bytesWritten: 1 } });
    });
    const result = await hb(['cp', local, 'web:src'], fetch);
    expect(result.code).toBe(0);
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.query.path)).toEqual(['src', 'src/a.txt']);
    expect(result.stdout).toContain('Kopyalandı:');
    expect(result.stdout).toContain('web:/workspace/src/a.txt');
  });

  it('downloads into an existing local directory under the remote name, bytes unchanged', async () => {
    const machine = fakeMachine({ name: 'web' });
    const { fetch, calls } = fakeFetch(machine, (call) =>
      call.method === 'GET' && call.path === RAW_PATH(machine.sandboxId)
        ? new Response(BINARY, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
        : undefined,
    );
    const result = await hb(['cp', 'web:/workspace/out/report.bin', dir], fetch);
    expect(result.code).toBe(0);
    expect(calls.find((c) => c.path === RAW_PATH(machine.sandboxId))?.query.path).toBe('out/report.bin');
    expect(readFileSync(join(dir, 'report.bin')).equals(Buffer.from(BINARY))).toBe(true);
    // No temp file left behind.
    expect(readdirSync(dir)).toEqual(['report.bin']);
  });

  it('a remote directory without -r is CP_IS_DIRECTORY (exit 2)', async () => {
    const machine = fakeMachine({ name: 'web' });
    const { fetch } = fakeFetch(machine, (call) => (call.method === 'GET' ? isDirectory() : undefined));
    const result = await hb(['cp', 'web:src', dir, '--json'], fetch);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).error.code).toBe('CP_IS_DIRECTORY');
  });

  it('a paused machine is refused before any transfer, with the resume hint (exit 6)', async () => {
    const machine = fakeMachine({ name: 'web', status: 'paused' });
    const local = join(dir, 'a.txt');
    writeFileSync(local, 'x');
    const { fetch, calls } = fakeFetch(machine, () => undefined);
    const result = await hb(['cp', local, 'web:'], fetch);
    expect(result.code).toBe(6);
    expect(result.stderr).toContain('hb resume web');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('usage errors never call the API: two local paths, a missing file, a directory without -r, a too large file', async () => {
    const machine = fakeMachine({ name: 'web' });
    const { fetch, calls } = fakeFetch(machine, () => undefined);
    expect((await hb(['cp', 'a', 'b'], fetch)).stderr).toContain('CP_NEEDS_ONE_REMOTE');
    expect((await hb(['cp', 'web:a', 'web:b'], fetch)).stderr).toContain('CP_NEEDS_ONE_REMOTE');
    expect((await hb(['cp', join(dir, 'nope'), 'web:'], fetch)).code).toBe(4);
    expect((await hb(['cp', dir, 'web:'], fetch)).stderr).toContain('CP_IS_DIRECTORY');
    expect((await hb(['cp', join(dir, 'x'), 'web:/etc/x'], fetch)).stderr).toContain(
      'CP_REMOTE_PATH_OUTSIDE_WORKSPACE',
    );
    expect(calls).toHaveLength(0);
    const big = join(dir, 'big.bin');
    // Sparse: the size check runs on stat, before anything is read.
    writeFileSync(big, '');
    truncateSync(big, 100 * 1024 * 1024 + 1);
    const tooLarge = await hb(['cp', big, 'web:'], fetch);
    expect(tooLarge.stderr).toContain('CP_FILE_TOO_LARGE');
    expect(tooLarge.stderr).toContain('100 MB');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('a machine on a host not yet upgraded: the API 413 names its 8 MB limit, the CLI shows it', async () => {
    const machine = fakeMachine({ name: 'web' });
    const { fetch } = fakeFetch(machine, (call) =>
      call.method === 'PUT'
        ? jsonResponse(413, {
            statusCode: 413,
            error: 'Payload Too Large',
            message: 'File exceeds 8388608 bytes',
            details: { limitBytes: 8 * 1024 * 1024 },
          })
        : undefined,
    );
    const nine = join(dir, 'nine.bin');
    writeFileSync(nine, Buffer.alloc(9 * 1024 * 1024));
    const result = await hb(['cp', nine, 'web:'], fetch);
    expect(result.stderr).toContain('CP_FILE_TOO_LARGE');
    expect(result.stderr).toContain('8 MB');
    expect(result.stderr).toContain('9.0 MB');
  });
});

describe('hb cp -r (tar on both sides)', () => {
  it('upload: one gzip archive with the tree, extracted by a remote command that removes it', async () => {
    const machine = fakeMachine({ name: 'web' });
    const src = join(dir, 'proje');
    mkdirSync(join(src, 'lib'), { recursive: true });
    writeFileSync(join(src, 'lib', 'a.bin'), BINARY);
    writeFileSync(join(src, 'README'), 'merhaba');
    let archive: Uint8Array | undefined;
    let command = '';
    const { fetch } = fakeFetch(machine, (call) => {
      if (call.method === 'PUT') {
        archive = call.raw;
        return jsonResponse(200, { data: { path: call.query.path, bytesWritten: call.raw?.length ?? 0 } });
      }
      if (call.method === 'POST' && call.path.endsWith('/exec')) {
        command = (call.body as { command: string }).command;
        return jsonResponse(201, { data: { executionId: 'exec_1' } });
      }
      if (call.path.endsWith('/executions/exec_1/output'))
        return sse('event: stdout\ndata: "proje"\n\nevent: exit\ndata: "0"\n\n');
      return undefined;
    });
    const result = await hb(['cp', '-r', src, 'web:'], fetch);
    expect(result.code).toBe(0);
    expect(command).toMatch(/^t='\.hb-cp-[0-9a-f]{12}\.tgz'; trap 'rm -f -- "\$t"' EXIT; /);
    expect(command).toContain('tar -xzf "$t" -C "$d" --no-same-owner');
    expect(result.stdout).toContain('web:/workspace/proje');
    // The uploaded archive really holds the tree.
    const out = join(dir, 'check');
    mkdirSync(out);
    execFileSync('tar', ['-xzf', '-', '-C', out], { input: Buffer.from(archive ?? []) });
    expect(readFileSync(join(out, 'lib', 'a.bin')).equals(Buffer.from(BINARY))).toBe(true);
    expect(readFileSync(join(out, 'README'), 'utf8')).toBe('merhaba');
  });

  it('download: remote archive → local tree; the remote archive is removed afterwards', async () => {
    const machine = fakeMachine({ name: 'web' });
    const tree = join(dir, 'tree');
    mkdirSync(join(tree, 'sub'), { recursive: true });
    writeFileSync(join(tree, 'sub', 'x.bin'), BINARY);
    const tgz = execFileSync('tar', ['-czf', '-', '-C', tree, '.']);
    const commands: string[] = [];
    let n = 0;
    const { fetch } = fakeFetch(machine, (call) => {
      if (call.method === 'POST' && call.path.endsWith('/exec')) {
        commands.push((call.body as { command: string }).command);
        n += 1;
        return jsonResponse(201, { data: { executionId: `exec_${n}` } });
      }
      if (call.path.includes('/executions/')) return sse('event: exit\ndata: "0"\n\n');
      if (call.method === 'GET' && call.path === RAW_PATH(machine.sandboxId)) {
        return new Response(new Uint8Array(tgz), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      }
      return undefined;
    });
    const target = join(dir, 'indirilen');
    const result = await hb(['cp', '-r', 'web:dist', target], fetch);
    expect(result.code).toBe(0);
    expect(readFileSync(join(target, 'sub', 'x.bin')).equals(Buffer.from(BINARY))).toBe(true);
    expect(commands[0]).toMatch(
      /^s='dist'; if \[ ! -d "\$s" \]; then exit 45; fi; tar -czf '\.hb-cp-[0-9a-f]{12}\.tgz'/,
    );
    expect(commands[1]).toMatch(/^rm -f -- '\.hb-cp-[0-9a-f]{12}\.tgz'$/);
  });

  it('download of a remote file with -r is CP_NOT_A_DIRECTORY', async () => {
    const machine = fakeMachine({ name: 'web' });
    const { fetch } = fakeFetch(machine, (call) => {
      if (call.method === 'POST' && call.path.endsWith('/exec'))
        return jsonResponse(201, { data: { executionId: 'exec_1' } });
      if (call.path.includes('/executions/')) return sse('event: exit\ndata: "45"\n\n');
      return undefined;
    });
    const result = await hb(['cp', '-r', 'web:a.txt', dir, '--json'], fetch);
    expect(JSON.parse(result.stdout).error.code).toBe('CP_NOT_A_DIRECTORY');
  });
});

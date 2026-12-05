import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readEvents } from '../src/api/exec';
import { buildCommand } from '../src/commands/exec';
import type { FetchLike } from '../src/http/client';
import { fakeMachine, toResponse } from './fake-api';
import { TEST_KEY, jsonResponse, runCli, type RunResult } from './helpers';

const machine = fakeMachine({ name: 'web' });
const PORT = {
  id: 'prt_1',
  sandboxId: machine.sandboxId,
  port: 3000,
  url: 'https://3000-k7m2x9qpz4.hbox.tr',
  access: 'private',
  autoWake: true,
  label: 'vite',
  blocked: false,
  createdAt: '2026-11-28T10:00:00.000Z',
};

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function sse(frames: string): Response {
  return new Response(frames, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** Scripted panel API: machine lookup plus whatever `route` answers (undefined → 404). */
function fakeFetch(route: (call: Call) => Response | undefined): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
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

const EXEC_PATH = `/sandboxes/${machine.sandboxId}/exec`;
const OUTPUT_PATH = `/sandboxes/${machine.sandboxId}/executions/exec_1/output`;

function execRoute(frames: string): (call: Call) => Response | undefined {
  return (call) => {
    if (call.method === 'POST' && call.path === EXEC_PATH)
      return jsonResponse(201, { data: { executionId: 'exec_1' } });
    if (call.method === 'GET' && call.path === OUTPUT_PATH) return sse(frames);
    return undefined;
  };
}

describe('buildCommand', () => {
  it('passes a single argument as a shell line and quotes several arguments', () => {
    expect(buildCommand(['ls | wc -l'])).toBe('ls | wc -l');
    expect(buildCommand(['sh', '-c', "echo 'hi' there"])).toBe(`sh -c 'echo '\\''hi'\\'' there'`);
    expect(buildCommand(['echo', ''])).toBe("echo ''");
  });
});

describe('readEvents', () => {
  it('parses events across chunk boundaries, skips heartbeat comments and unescapes line breaks', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(': ping\n\nevent: stdout\nda'));
        controller.enqueue(encoder.encode('ta: a\\nb\n\nevent: exit\ndata: 0\n\n'));
        controller.close();
      },
    });
    const events = [];
    for await (const event of readEvents(body)) events.push(event);
    expect(events).toEqual([
      { type: 'stdout', data: 'a\nb' },
      { type: 'exit', data: '0' },
    ]);
  });
});

describe('hb exec', () => {
  it('streams stdout and stderr and exits with the remote exit code', async () => {
    const { fetch, calls } = fakeFetch(
      execRoute('event: stdout\ndata: merhaba\\n\n\nevent: stderr\ndata: uyari\\n\n\nevent: exit\ndata: 3\n\n'),
    );
    const result = await hb(['exec', 'web', '--', 'echo', 'merhaba'], fetch);
    expect(result).toMatchObject({ code: 3, stdout: 'merhaba\n', stderr: 'uyari\n' });
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.body).toEqual({ command: 'echo merhaba' });
  });

  it('sends --timeout to the machine as timeoutMs', async () => {
    const { fetch, calls } = fakeFetch(execRoute('event: exit\ndata: 0\n\n'));
    const result = await hb(['exec', 'web', '--timeout', '60', '--', 'sleep 1'], fetch);
    expect(result.code).toBe(0);
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ command: 'sleep 1', timeoutMs: 60_000 });
  });

  it('--json writes one document with the collected output', async () => {
    const { fetch } = fakeFetch(execRoute('event: stdout\ndata: x\n\nevent: exit\ndata: 0\n\n'));
    const result = await hb(['exec', 'web', '--json', '--', 'echo x'], fetch);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ executionId: 'exec_1', exitCode: 0, stdout: 'x', stderr: '' });
  });

  it('a stream that ends without an exit event is session_lost (125)', async () => {
    const { fetch } = fakeFetch(execRoute('event: stdout\ndata: yarim\n\n'));
    const result = await hb(['exec', 'web', '--json', '--', 'long'], fetch);
    expect(result.code).toBe(125);
    const { error } = JSON.parse(result.stdout) as { error: { code: string; details: Record<string, unknown> } };
    expect(error.code).toBe('EXEC_STREAM_LOST');
    expect(error.details).toMatchObject({ remoteStarted: true, reason: 'session_lost', cliExitCode: 7 });
  });

  it('a busy host keeps its code and exits 125 before the command started', async () => {
    const { fetch } = fakeFetch((call) =>
      call.method === 'POST'
        ? new Response(JSON.stringify({ statusCode: 429, code: 'SANDBOX_HOST_BUSY', message: 'x' }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '5' },
          })
        : undefined,
    );
    const result = await hb(['exec', 'web', '--json', '--', 'ls'], fetch);
    expect(result.code).toBe(125);
    const { error } = JSON.parse(result.stdout) as { error: { code: string; details: Record<string, unknown> } };
    expect(error.code).toBe('SANDBOX_HOST_BUSY');
    expect(error.details).toMatchObject({ remoteStarted: false, reason: 'not_started', cliExitCode: 7 });
  });

  it('a command refused by the security scan: COMMAND_BLOCKED with the refused word and the way around (125, usage)', async () => {
    const blocked = {
      statusCode: 400,
      error: 'Bad Request',
      code: 'COMMAND_BLOCKED',
      message: 'x',
      details: { reason: 'loopback', target: { text: '12:00', host: '0.0.0.12' }, hint: 'use_shell_or_script' },
    };
    const { fetch } = fakeFetch((call) =>
      call.method === 'POST'
        ? new Response(JSON.stringify(blocked), { status: 400, headers: { 'content-type': 'application/json' } })
        : undefined,
    );
    const json = await hb(['exec', 'web', '--json', '--', 'echo', '12:00'], fetch);
    expect(json.code).toBe(125);
    const { error } = JSON.parse(json.stdout) as { error: { code: string; details: Record<string, unknown> } };
    expect(error.code).toBe('COMMAND_BLOCKED');
    expect(error.details).toMatchObject({
      remoteStarted: false,
      reason: 'not_started',
      cliExitCode: 2,
      apiDetails: { reason: 'loopback', target: { text: '12:00', host: '0.0.0.12' } },
    });
    const human = await hb(['exec', 'web', '--', 'echo', '12:00'], fetch);
    expect(human.code).toBe(125);
    expect(human.stderr).toContain('"12:00" bir ağ adresi (0.0.0.12) gibi göründüğü için engellendi');
    expect(human.stderr).toContain('hb sh <makine>');
    expect(human.stderr).toContain('hb exec <makine> -- sh betik.sh');
    expect(human.stderr).toContain('COMMAND_BLOCKED');
  });

  it('needs a machine and a command, and validates --timeout', async () => {
    const { fetch, calls } = fakeFetch(() => undefined);
    expect((await hb(['exec'], fetch)).code).toBe(125);
    expect((await hb(['exec', 'web'], fetch)).code).toBe(125);
    expect((await hb(['exec', 'web', '--timeout', '0', '--', 'ls'], fetch)).code).toBe(125);
    expect(calls).toHaveLength(0);
  });
});

describe('hb ports', () => {
  // Preview token of the fake API: generated per run, never a fixed literal.
  const previewToken = randomBytes(18).toString('hex');
  const portRoutes = (call: Call): Response | undefined => {
    const base = `/sandboxes/${machine.sandboxId}/ports`;
    if (call.method === 'GET' && call.path === base) return jsonResponse(200, { data: [PORT] });
    if (call.method === 'POST' && call.path === base) return jsonResponse(201, { data: PORT });
    if (call.method === 'DELETE' && call.path === `${base}/prt_1`) return new Response(null, { status: 204 });
    if (call.method === 'POST' && call.path === `${base}/prt_1/tokens`) {
      return jsonResponse(201, {
        data: { token: previewToken, expiresAt: '2026-11-28T11:00:00.000Z', jti: 'Q2hhbmdl' },
      });
    }
    return undefined;
  };

  it('ls prints a table with the preview URL', async () => {
    const { fetch } = fakeFetch(portRoutes);
    const result = await hb(['ports', 'ls', 'web'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('3000');
    expect(result.stdout).toContain('https://3000-k7m2x9qpz4.hbox.tr');
  });

  it('expose sends port and label and prints only the URL on stdout', async () => {
    const { fetch, calls } = fakeFetch(portRoutes);
    const result = await hb(['ports', 'expose', 'web', '3000', '--label', 'vite'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('https://3000-k7m2x9qpz4.hbox.tr\n');
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/ports'))?.body).toEqual({
      port: 3000,
      label: 'vite',
    });
  });

  it('token prints only the token on stdout and passes --ttl', async () => {
    const { fetch, calls } = fakeFetch(portRoutes);
    const result = await hb(['ports', 'token', 'web', '3000', '--ttl', '600'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${previewToken}\n`);
    expect(result.stderr).toContain('X-Hadronbox-Preview-Token');
    expect(calls.find((c) => c.path.endsWith('/tokens'))?.body).toEqual({ ttlSeconds: 600 });
  });

  it('rm closes the port; an unknown port is PORT_NOT_FOUND (exit 4)', async () => {
    const { fetch, calls } = fakeFetch(portRoutes);
    expect((await hb(['ports', 'rm', 'web', '3000'], fetch)).code).toBe(0);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
    const missing = await hb(['ports', 'rm', 'web', '9999', '--json'], fetch);
    expect(missing.code).toBe(4);
    expect((JSON.parse(missing.stdout) as { error: { code: string } }).error.code).toBe('PORT_NOT_FOUND');
  });

  it('rejects an invalid port or ttl before any request', async () => {
    const { fetch, calls } = fakeFetch(portRoutes);
    expect((await hb(['ports', 'expose', 'web', '70000'], fetch)).code).toBe(2);
    expect((await hb(['ports', 'token', 'web', '3000', '--ttl', '5'], fetch)).code).toBe(2);
    expect(calls).toHaveLength(0);
  });
});

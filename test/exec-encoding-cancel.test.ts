import { describe, expect, it } from 'vitest';
import { readEvents, streamEncoding } from '../src/api/exec';
import type { FetchLike } from '../src/http/client';
import { Cli } from '../src/main';
import { fakeMachine, toResponse } from './fake-api';
import { MemoryWriter, TEST_KEY, jsonResponse, runCli } from './helpers';

const machine = fakeMachine({ name: 'web' });
const OUTPUT_PATH = `/sandboxes/${machine.sandboxId}/executions/exec_1/output`;
const CANCEL_PATH = `/sandboxes/${machine.sandboxId}/executions/exec_1/cancel`;
const ENV = {
  HADRONBOX_CONFIG_DIR: '/nonexistent/hb',
  HADRONBOX_API_KEY: TEST_KEY,
  HADRONBOX_API_URL: 'https://api.test',
};

interface Call {
  method: string;
  path: string;
  headers: Headers;
}

function fakeFetch(output: () => Response): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    const call = { method: init.method ?? 'GET', path: url.pathname, headers: new Headers(init.headers) };
    calls.push(call);
    if (url.pathname === '/sandboxes') {
      return Promise.resolve(
        jsonResponse(200, {
          data: [toResponse(machine)],
          pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
          quota: { used: 1, limit: 2 },
        }),
      );
    }
    if (call.method === 'POST' && url.pathname.endsWith('/exec')) {
      return Promise.resolve(jsonResponse(201, { data: { executionId: 'exec_1' } }));
    }
    if (url.pathname === OUTPUT_PATH) return Promise.resolve(output());
    if (call.method === 'POST' && url.pathname === CANCEL_PATH) {
      return Promise.resolve(jsonResponse(200, { data: { executionId: 'exec_1', cancelled: true } }));
    }
    return Promise.resolve(jsonResponse(404, { statusCode: 404, code: 'NOT_FOUND', message: 'x' }));
  };
  return { fetch, calls };
}

function stream(text: string, headers: Record<string, string>): Response {
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream', ...headers } });
}

describe('exec output encoding (literal "\\n" stays text)', () => {
  it('asks for JSON data and decodes it exactly when the API confirms', async () => {
    const { fetch, calls } = fakeFetch(() =>
      stream('event: stdout\ndata: "a\\\\nb\\r\\nc\\n"\n\nevent: exit\ndata: "0"\n\n', {
        'x-sse-data-encoding': 'json',
      }),
    );
    const result = await runCli(['exec', 'web', '--', 'printf x'], { env: ENV, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('a\\nb\r\nc\n');
    expect(calls.find((c) => c.path === OUTPUT_PATH)?.headers.get('x-sse-data-encoding')).toBe('json');
  });

  it('an older API (no confirmation header) is still read in its escaped form', async () => {
    const { fetch } = fakeFetch(() => stream('event: stdout\ndata: a\\nb\n\nevent: exit\ndata: 3\n\n', {}));
    const result = await runCli(['exec', 'web', '--', 'x'], { env: ENV, fetch });
    expect(result).toMatchObject({ code: 3, stdout: 'a\nb' });
  });

  it('readEvents: JSON data spanning chunks; a non-JSON line is passed through', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: stdout\ndata: "x\\\\'));
        controller.enqueue(encoder.encode('n"\n\nevent: stderr\ndata: raw\n\n'));
        controller.close();
      },
    });
    const events = [];
    for await (const event of readEvents(body, 'json')) events.push(event);
    expect(events).toEqual([
      { type: 'stdout', data: 'x\\n' },
      { type: 'stderr', data: 'raw' },
    ]);
    expect(streamEncoding(new Response('', { headers: { 'X-Sse-Data-Encoding': 'JSON' } }))).toBe('json');
    expect(streamEncoding(new Response(''))).toBe('escaped');
  });
});

describe('exec Ctrl+C stops the remote command', () => {
  it('SIGINT cleanup calls POST .../cancel once the command runs; nothing is registered before or after', async () => {
    let close: (() => void) | undefined;
    const { fetch, calls } = fakeFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              close = () => {
                controller.enqueue(new TextEncoder().encode('event: exit\ndata: "137"\n\n'));
                controller.close();
              };
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream', 'x-sse-data-encoding': 'json' } },
        ),
    );
    const stderr = new MemoryWriter();
    const cli = new Cli({
      argv: ['exec', 'web', '--', 'sleep 1000'],
      env: ENV,
      stdout: new MemoryWriter(),
      stderr,
      platform: 'linux',
      homedir: '/home/test',
      fetch,
    });
    expect(cli.interruptCleanup()).toBeNull();
    const run = cli.run();
    for (let i = 0; i < 50 && close === undefined; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    const cleanup = cli.interruptCleanup();
    expect(cleanup).not.toBeNull();
    await cleanup;
    expect(calls.filter((c) => c.method === 'POST' && c.path === CANCEL_PATH)).toHaveLength(1);
    expect(stderr.text).toContain('Makinedeki komut durduruldu.');
    close?.();
    await run;
    expect(cli.interruptCleanup()).toBeNull();
    expect(cli.interrupt()).toBe(130);
  });
});

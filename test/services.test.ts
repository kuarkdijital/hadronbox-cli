import { describe, expect, it } from 'vitest';
import { renderServices } from '../src/commands/services';
import { parseMachineService } from '../src/api/services';
import type { FetchLike } from '../src/http/client';
import { fakeMachine, toResponse } from './fake-api';
import { TEST_KEY, jsonResponse, runCli, type RunResult } from './helpers';

const machine = fakeMachine({ name: 'web' });
const BASE = `/sandboxes/${machine.sandboxId}/services`;

const SERVICE = {
  name: 'opencode',
  command: 'opencode serve --hostname 0.0.0.0 --port 4096',
  cwd: '/workspace',
  enabled: true,
  restart: 'always',
  state: 'running',
  pid: 42,
  restarts: 1,
  lastExitCode: null,
  lastExitSignal: null,
  lastError: null,
  stateSince: '2026-12-03T10:00:00.000Z',
  observedAt: '2026-12-03T10:12:00.000Z',
  createdAt: '2026-12-03T09:00:00.000Z',
  updatedAt: '2026-12-03T09:00:00.000Z',
};

const SERVICES = [
  SERVICE,
  {
    ...SERVICE,
    name: 'worker',
    command: 'python worker.py',
    restart: 'on-failure',
    state: 'crashloop',
    pid: null,
    restarts: 7,
    lastExitCode: 1,
    lastError: 'exited with code 1',
  },
  { ...SERVICE, name: 'dev', state: 'stopped', enabled: false, pid: null, lastExitSignal: 'SIGTERM' },
];

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function error(status: number, code: string): Response {
  return jsonResponse(status, { statusCode: status, error: 'x', code, message: 'x' });
}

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
    return Promise.resolve(route(call) ?? error(404, 'NOT_FOUND'));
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

const apiCalls = (calls: Call[]): Call[] =>
  calls.filter((c) => c.path !== '/sandboxes' && !c.path.startsWith('/sandboxes?'));

describe('renderServices', () => {
  const now = Date.parse('2026-12-03T10:12:00.000Z');

  it('one row per service: state label, time in state, restarts, last exit, command; errors below', () => {
    const text = renderServices(SERVICES.map(parseMachineService), 'tr', now);
    expect(text).toContain('SERVİS');
    expect(text).toMatch(/opencode\s+çalışıyor\s+12 dk\s+1\s+-\s+opencode serve/);
    expect(text).toMatch(/worker\s+sürekli çöküyor\s+\S+.*\s+7\s+1\s+python worker\.py/);
    expect(text).toMatch(/dev\s+durduruldu\s+.*SIGTERM/);
    expect(text).toContain('worker: exited with code 1');
    const en = renderServices(SERVICES.map(parseMachineService), 'en', now);
    expect(en).toMatch(/worker\s+crash loop/);
    expect(en).toContain('LAST EXIT');
  });

  it('an unknown future state is shown raw; an empty list points to hb services add', () => {
    expect(renderServices([parseMachineService({ ...SERVICE, state: 'sleeping' })], 'en', now)).toMatch(
      /opencode\s+sleeping/,
    );
    expect(renderServices([], 'tr')).toContain('hb services add <makine> <servis> -- <komut>');
  });
});

describe('hb services ls', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'GET' && call.path === BASE ? jsonResponse(200, { data: SERVICES }) : undefined;

  it('lists the services (Turkish) and prints the raw API objects with --json', async () => {
    const { fetch } = fakeFetch(route);
    const result = await hb(['services', 'ls', 'web'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/worker\s+sürekli çöküyor/);
    const json = await hb(['services', 'ls', 'web', '--json'], fetch);
    expect(JSON.parse(json.stdout)).toEqual(SERVICES);
  });

  it('needs the machine; an unknown machine is MACHINE_NOT_FOUND (exit 4)', async () => {
    const { fetch } = fakeFetch(route);
    expect((await hb(['services', 'ls'], fetch)).code).toBe(2);
    expect((await hb(['services', 'ls', 'nope'], fetch)).code).toBe(4);
  });

  it('the svc alias works', async () => {
    const { fetch } = fakeFetch(route);
    expect((await hb(['svc', 'list', 'web'], fetch)).code).toBe(0);
  });
});

describe('hb services add', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'POST' && call.path === BASE
      ? jsonResponse(201, { data: { ...SERVICE, ...(call.body as object), state: 'pending' } })
      : undefined;

  it('takes the command after "--" (several words = quoted argv) with --cwd, --restart and --disabled', async () => {
    const { fetch, calls } = fakeFetch(route);
    const result = await hb(
      [
        'services',
        'add',
        'web',
        'opencode',
        '--cwd',
        '/workspace/app',
        '--restart',
        'on-failure',
        '--disabled',
        '--',
        'opencode',
        'serve',
        '--port',
        '4096',
      ],
      fetch,
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('opencode\n');
    expect(result.stderr).toContain('hb services ls web');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      name: 'opencode',
      command: 'opencode serve --port 4096',
      cwd: '/workspace/app',
      restart: 'on-failure',
      enabled: false,
    });
  });

  it('one argument after "--" is sent as a shell line; --command works too', async () => {
    const { fetch, calls } = fakeFetch(route);
    await hb(['services', 'add', 'web', 'dev', '--', 'npm run dev && echo ok'], fetch);
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'dev', command: 'npm run dev && echo ok' });
    const second = fakeFetch(route);
    await hb(['services', 'add', 'web', 'dev', '--command', 'npm start'], second.fetch);
    expect(second.calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'dev', command: 'npm start' });
  });

  it('bad input is refused before any request (exit 2)', async () => {
    const { fetch, calls } = fakeFetch(route);
    expect((await hb(['services', 'add', 'web', 'dev'], fetch)).code).toBe(2);
    expect((await hb(['services', 'add', 'web', 'Dev', '--', 'x'], fetch)).code).toBe(2);
    expect((await hb(['services', 'add', 'web', 'dev', '--cwd', 'relative', '--', 'x'], fetch)).code).toBe(2);
    expect((await hb(['services', 'add', 'web', 'dev', '--cwd', '/a/../b', '--', 'x'], fetch)).code).toBe(2);
    expect((await hb(['services', 'add', 'web', 'dev', '--restart', 'never', '--', 'x'], fetch)).code).toBe(2);
    expect((await hb(['services', 'add', 'web', 'dev', '--', 'x'.repeat(4097)], fetch)).code).toBe(2);
    expect((await hb(['services', 'add', 'web', 'dev', '--command', 'a', '--', 'b'], fetch)).code).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it('the limit (exit 5), a taken name (exit 6) and an old image (exit 6) get their messages', async () => {
    const limit = fakeFetch(() =>
      jsonResponse(402, {
        statusCode: 402,
        error: 'x',
        code: 'PLAN_LIMIT_SERVICES',
        message: 'x',
        details: { resource: 'servicesPerMachine', limit: 3, used: 3 },
      }),
    );
    const r1 = await hb(['services', 'add', 'web', 'dev', '--', 'x'], limit.fetch);
    expect(r1.code).toBe(5);
    expect(r1.stderr).toContain('servis');
    const taken = fakeFetch(() => error(409, 'SERVICE_NAME_TAKEN'));
    const r2 = await hb(['services', 'add', 'web', 'dev', '--', 'x'], taken.fetch);
    expect(r2.code).toBe(6);
    expect(r2.stderr).toContain('hb services edit');
    const old = fakeFetch(() => error(409, 'SERVICES_UNSUPPORTED'));
    expect((await hb(['services', 'add', 'web', 'dev', '--', 'x'], old.fetch)).code).toBe(6);
  });
});

describe('hb services edit', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'PATCH' && call.path === `${BASE}/opencode`
      ? jsonResponse(200, { data: { ...SERVICE, ...(call.body as object) } })
      : undefined;

  it('PATCHes only the given fields', async () => {
    const { fetch, calls } = fakeFetch(route);
    const result = await hb(['services', 'edit', 'web', 'opencode', '--restart', 'on-failure'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Servis güncellendi: opencode');
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ restart: 'on-failure' });
    const second = fakeFetch(route);
    await hb(['services', 'edit', 'web', 'opencode', '--cwd', '/srv', '--', 'opencode', 'serve'], second.fetch);
    expect(second.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ command: 'opencode serve', cwd: '/srv' });
  });

  it('nothing to change is a usage error (exit 2); an unknown service is SERVICE_NOT_FOUND (exit 4)', async () => {
    const { fetch, calls } = fakeFetch(route);
    expect((await hb(['services', 'edit', 'web', 'opencode'], fetch)).code).toBe(2);
    expect(calls).toHaveLength(0);
    const missing = fakeFetch(() => error(404, 'SERVICE_NOT_FOUND'));
    const result = await hb(['services', 'edit', 'web', 'nope', '--restart', 'always'], missing.fetch);
    expect(result.code).toBe(4);
    expect(result.stderr).toContain('hb services ls');
  });
});

describe('hb services rm', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'DELETE' && call.path === `${BASE}/opencode` ? new Response(null, { status: 204 }) : undefined;

  it('--yes deletes; without it a non-interactive run asks for confirmation (exit 2, no DELETE)', async () => {
    const { fetch, calls } = fakeFetch(route);
    const refused = await hb(['services', 'rm', 'web', 'opencode'], fetch);
    expect(refused.code).toBe(2);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const result = await hb(['services', 'rm', 'web', 'opencode', '--yes'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Servis silindi: opencode');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
    const json = await hb(['services', 'rm', 'web', 'opencode', '-y', '--json'], fetch);
    expect(JSON.parse(json.stdout)).toEqual({ name: 'opencode', deleted: true });
  });
});

describe('hb services start | stop | restart', () => {
  it('posts to the action route', async () => {
    for (const action of ['start', 'stop', 'restart']) {
      const { fetch, calls } = fakeFetch((call) =>
        call.method === 'POST' && call.path === `${BASE}/opencode/${action}`
          ? jsonResponse(200, { data: SERVICE })
          : undefined,
      );
      const result = await hb(['services', action, 'web', 'opencode'], fetch);
      expect(result.code, action).toBe(0);
      expect(result.stdout).toContain('opencode');
      expect(apiCalls(calls).map((c) => `${c.method} ${c.path}`)).toEqual([`POST ${BASE}/opencode/${action}`]);
    }
  });

  it('restarting a stopped service is SERVICE_DISABLED (exit 6) with a hint to start it', async () => {
    const { fetch } = fakeFetch(() => error(409, 'SERVICE_DISABLED'));
    const result = await hb(['services', 'restart', 'web', 'opencode'], fetch);
    expect(result.code).toBe(6);
    expect(result.stderr).toContain('hb services start');
  });
});

describe('hb services logs', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'GET' && call.path.startsWith(`${BASE}/opencode/logs`)
      ? jsonResponse(200, { data: { name: 'opencode', output: 'listening on 4096', bytes: 17, truncated: true } })
      : undefined;

  it('writes the output as is, a truncation note on stderr, and passes --tail', async () => {
    const { fetch, calls } = fakeFetch(route);
    const result = await hb(['services', 'logs', 'web', 'opencode', '--tail', '4096'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('listening on 4096\n');
    expect(result.stderr).toContain('--tail');
    expect(calls.some((c) => c.path === `${BASE}/opencode/logs?tail=4096`)).toBe(true);
    const json = await hb(['services', 'logs', 'web', 'opencode', '--json'], fetch);
    expect(JSON.parse(json.stdout)).toMatchObject({ output: 'listening on 4096', truncated: true });
  });

  it('an out-of-range --tail is refused before any request (exit 2)', async () => {
    const { fetch, calls } = fakeFetch(route);
    for (const tail of ['0', '262145', 'abc']) {
      expect((await hb(['services', 'logs', 'web', 'opencode', '--tail', tail], fetch)).code, tail).toBe(2);
    }
    expect(calls).toHaveLength(0);
  });
});

import { describe, expect, it } from 'vitest';
import { listValue, parseArguments } from '../src/args/parse';
import type { FetchLike } from '../src/http/client';
import { fakeMachine, toResponse } from './fake-api';
import { TEST_KEY, jsonResponse, runCli, type RunResult } from './helpers';

const machine = fakeMachine({ name: 'web' });
const BASE = `/sandboxes/${machine.sandboxId}/tools`;

const TOOLS = [
  { id: 'node', state: 'ready', progressPct: 100, step: null, version: '26.13.1', errorCode: null },
  { id: 'claude-code', state: 'installing', progressPct: 45, step: 'download', version: null, errorCode: null },
  { id: 'codex', state: 'pending', progressPct: 0, step: null, version: null, errorCode: null },
  { id: 'gemini-cli', state: 'failed', progressPct: 0, step: null, version: null, errorCode: 'NETWORK' },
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
    if (call.method === 'POST' && url.pathname === '/sandboxes') {
      return Promise.resolve(jsonResponse(201, { data: toResponse({ ...machine, name: 'web' }) }));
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

describe('repeatable options', () => {
  it('collects every value of a repeatable string option, in order', () => {
    const specs = { tool: { type: 'string', repeatable: true, description: { tr: 'x', en: 'x' } } } as const;
    const args = parseArguments(['--tool', 'a', '--tool=b', '--tool', 'a'], specs);
    expect(listValue(args, 'tool')).toEqual(['a', 'b', 'a']);
    expect(listValue(args, 'other')).toEqual([]);
  });
});

describe('hb tools ls', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'GET' && call.path === BASE ? jsonResponse(200, { data: TOOLS }) : undefined;

  it('prints one row per tool with state, progress + step, version and error code (Turkish)', async () => {
    const { fetch } = fakeFetch(route);
    const result = await hb(['tools', 'ls', 'web'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('ARAÇ');
    expect(result.stdout).toMatch(/node\s+hazır\s+26\.13\.1/);
    expect(result.stdout).toMatch(/claude-code\s+kuruluyor\s+%45 · indiriliyor/);
    expect(result.stdout).toMatch(/codex\s+bekliyor/);
    expect(result.stdout).toMatch(/gemini-cli\s+başarısız\s+NETWORK/);
  });

  it('English output and --json print the raw API objects', async () => {
    const { fetch } = fakeFetch(route);
    const en = await hb(['tools', 'ls', 'web', '--lang', 'en'], fetch);
    expect(en.stdout).toMatch(/claude-code\s+installing\s+%45 · downloading/);
    const json = await hb(['tools', 'ls', 'web', '--json'], fetch);
    expect((JSON.parse(json.stdout) as unknown[]).length).toBe(4);
  });

  it('says so when the machine has no tools', async () => {
    const { fetch } = fakeFetch((call) => (call.path === BASE ? jsonResponse(200, { data: [] }) : undefined));
    const result = await hb(['tools', 'ls', 'web'], fetch);
    expect(result.stdout).toContain('Makinede araç yok');
  });

  it('an unknown machine is MACHINE_NOT_FOUND (exit 4)', async () => {
    const { fetch } = fakeFetch(route);
    expect((await hb(['tools', 'ls', 'nope'], fetch)).code).toBe(4);
  });
});

describe('hb tools add', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'POST' && call.path === BASE ? jsonResponse(202, { data: TOOLS }) : undefined;

  it('sends positional ids and --tool values together, de-duplicated', async () => {
    const { fetch, calls } = fakeFetch(route);
    const result = await hb(['tools', 'add', 'web', 'claude-code', '--tool', 'go', '--tool', 'claude-code'], fetch);
    expect(result.code).toBe(0);
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ tools: ['claude-code', 'go'] });
    expect(result.stderr).toContain('arka planda kuruluyor');
  });

  it('needs at least one tool and a well-formed id (exit 2, no request)', async () => {
    const { fetch, calls } = fakeFetch(route);
    expect((await hb(['tools', 'add', 'web'], fetch)).code).toBe(2);
    expect((await hb(['tools', 'add', 'web', 'Bad_ID'], fetch)).code).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it('a machine that is not running → INVALID_STATE (exit 6); a disk-budget refusal → exit 2 with its message', async () => {
    const creating = fakeFetch((call) =>
      call.method === 'POST' && call.path === BASE ? error(409, 'INVALID_STATE') : undefined,
    );
    expect((await hb(['tools', 'add', 'web', 'go'], creating.fetch)).code).toBe(6);
    const budget = fakeFetch((call) =>
      call.method === 'POST' && call.path === BASE ? error(400, 'TOOLS_DISK_BUDGET') : undefined,
    );
    const result = await hb(['tools', 'add', 'web', 'rust'], budget.fetch);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('araç diskine sığmıyor');
  });
});

describe('hb tools retry', () => {
  it('posts to the retry route', async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.method === 'POST' && call.path === `${BASE}/codex/retry`
        ? jsonResponse(202, { data: { id: 'codex', state: 'pending', progressPct: 0 } })
        : undefined,
    );
    const result = await hb(['tools', 'retry', 'web', 'codex'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('codex');
    expect(calls.some((c) => c.path === `${BASE}/codex/retry`)).toBe(true);
  });

  it('TOOL_NOT_RETRYABLE → exit 6 with the "attempts used up" message; TOOL_NOT_FOUND → exit 4', async () => {
    const used = fakeFetch(() => error(409, 'TOOL_NOT_RETRYABLE'));
    const r1 = await hb(['tools', 'retry', 'web', 'codex'], used.fetch);
    expect(r1.code).toBe(6);
    expect(r1.stderr).toContain('deneme hakkı bitti');
    const missing = fakeFetch(() => error(404, 'TOOL_NOT_FOUND'));
    expect((await hb(['tools', 'retry', 'web', 'codex'], missing.fetch)).code).toBe(4);
  });

  it('needs the tool argument', async () => {
    const { fetch } = fakeFetch(() => undefined);
    expect((await hb(['tools', 'retry', 'web'], fetch)).code).toBe(2);
  });
});

describe('hb machines create --tool', () => {
  const create = (call: Call): Response | undefined => (call.method === 'POST' ? undefined : undefined);

  it('sends the repeated ids as `tools` and points to `hb tools ls`', async () => {
    const { fetch, calls } = fakeFetch(create);
    const result = await hb(['machines', 'create', 'web', '--tool', 'claude-code', '--tool', 'node'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('web\n');
    expect(calls.find((c) => c.method === 'POST' && c.path === '/sandboxes')?.body).toMatchObject({
      name: 'web',
      tools: ['claude-code', 'node'],
    });
    expect(result.stderr).toContain('hb tools ls web');
  });

  it('sends no `tools` without --tool', async () => {
    const { fetch, calls } = fakeFetch(create);
    await hb(['machines', 'create', 'web'], fetch);
    expect(calls.find((c) => c.method === 'POST')?.body).not.toHaveProperty('tools');
  });

  it('--tool with --snapshot is refused before any request (exit 2)', async () => {
    const { fetch, calls } = fakeFetch(create);
    const result = await hb(
      ['machines', 'create', 'web', '--tool', 'node', '--snapshot', 'snp_123e4567-e89b-12d3-a456-426614174000'],
      fetch,
    );
    expect(result.code).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it('the API answering TOOLS_WITH_SNAPSHOT / VALIDATION maps to exit 2', async () => {
    const calls: Call[] = [];
    const fetch: FetchLike = (_input, init) => {
      calls.push({ method: init.method ?? 'GET', path: '', body: undefined });
      return Promise.resolve(error(400, 'TOOLS_WITH_SNAPSHOT'));
    };
    const result = await hb(['machines', 'create', 'web', '--tool', 'node'], fetch);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Anlık görüntüden');
  });
});

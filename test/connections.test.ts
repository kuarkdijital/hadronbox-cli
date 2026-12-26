import { describe, expect, it } from 'vitest';
import { normalizePastedCode } from '../src/commands/connections';
import type { FetchLike } from '../src/http/client';
import type { MainIO } from '../src/main';
import type { Prompter } from '../src/prompt';
import { TEST_KEY, jsonResponse, runCli, type RunResult } from './helpers';

const CODE = `abcDEF123_-.~xyz#${'s'.repeat(43)}`;
const URL_ = 'https://claude.ai/oauth/authorize?code=true&client_id=x&state=abc';
const CONNECTION = {
  id: 'ccn_0f3c2b1a9e8d7c6b5a4f3e2d1c0b9a8f',
  provider: 'claude',
  status: 'active',
  accountEmail: 'ayse@example.com',
  scopes: ['user:profile', 'user:inference'],
  connectedAt: '2026-12-17T09:00:00.000Z',
  lastRefreshAt: null,
};

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function error(status: number, code: string): Response {
  return jsonResponse(status, { statusCode: status, error: 'x', code, message: 'server text' });
}

function fakeFetch(route: (call: Call) => Response | undefined): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.pathname,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    return Promise.resolve(route(call) ?? error(404, 'NOT_FOUND'));
  };
  return { fetch, calls };
}

const defaultRoute = (call: Call): Response | undefined => {
  if (call.method === 'POST' && call.path === '/connections/claude/start') {
    return jsonResponse(200, { data: { authorizeUrl: URL_, expiresAt: '2026-12-17T09:10:00.000Z' } });
  }
  if (call.method === 'POST' && call.path === '/connections/claude/finish') {
    return jsonResponse(200, { data: CONNECTION });
  }
  if (call.method === 'DELETE' && call.path === '/connections/claude') return new Response(null, { status: 204 });
  if (call.method === 'GET' && call.path === '/connections') return jsonResponse(200, { data: [CONNECTION] });
  return undefined;
};

function prompter(answers: { secret?: string; confirm?: boolean }): Prompter & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async confirm(question) {
      asked.push(question);
      return answers.confirm ?? false;
    },
    async secret(question) {
      asked.push(question);
      return answers.secret ?? '';
    },
    async text(question) {
      asked.push(question);
      return '';
    },
  };
}

function hb(
  argv: string[],
  fetch: FetchLike,
  extra: Partial<MainIO> = {},
  options: { tty?: boolean } = {},
): Promise<RunResult> {
  return runCli(
    argv,
    {
      env: {
        HADRONBOX_CONFIG_DIR: '/nonexistent/hb',
        HADRONBOX_API_KEY: TEST_KEY,
        HADRONBOX_API_URL: 'https://api.test',
      },
      fetch,
      ...extra,
    },
    options,
  );
}

describe('normalizePastedCode', () => {
  it('trims and accepts code#state; refuses a paste without the state part', () => {
    expect(normalizePastedCode(`  ${CODE}\n`)).toBe(CODE);
    expect(() => normalizePastedCode('abc')).toThrow(expect.objectContaining({ code: 'CLAUDE_CODE_MALFORMED' }));
    expect(() => normalizePastedCode('abc#short')).toThrow(expect.objectContaining({ code: 'CLAUDE_CODE_MALFORMED' }));
    expect(() => normalizePastedCode(`a b#${'s'.repeat(20)}`)).toThrow();
  });
});

describe('hb connect claude', () => {
  it('interactive: starts, shows the URL, asks for the code without echoing it and finishes', async () => {
    const { fetch, calls } = fakeFetch(defaultRoute);
    const ask = prompter({ secret: `${CODE}\n` });
    const r = await hb(['connect', 'claude'], fetch, { prompter: ask }, { tty: true });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(URL_);
    expect(r.stderr).toContain('kodu buraya yapıştır');
    expect(ask.asked).toEqual(['Kod:']);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /connections/claude/start',
      'POST /connections/claude/finish',
    ]);
    expect(calls[1]?.body).toEqual({ code: CODE });
    expect(r.stdout).toContain('Claude Code bağlandı: ayse@example.com');
    // The pasted code never shows up in the output.
    expect(`${r.stdout}${r.stderr}`).not.toContain(CODE);
  });

  it('interactive --json: the result is the connection document', async () => {
    const { fetch } = fakeFetch(defaultRoute);
    const r = await hb(['connect', 'claude', '--json'], fetch, { prompter: prompter({ secret: CODE }) }, { tty: true });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ id: CONNECTION.id, status: 'active' });
  });

  it('an empty paste cancels without calling finish', async () => {
    const { fetch, calls } = fakeFetch(defaultRoute);
    const r = await hb(['connect', 'claude'], fetch, { prompter: prompter({ secret: '  ' }) }, { tty: true });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('iptal');
    expect(calls.map((c) => c.path)).toEqual(['/connections/claude/start']);
  });

  it('a malformed paste is refused locally (exit 2)', async () => {
    const { fetch, calls } = fakeFetch(defaultRoute);
    const r = await hb(['connect', 'claude'], fetch, { prompter: prompter({ secret: 'nohash' }) }, { tty: true });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('# işareti dahil');
    expect(calls).toHaveLength(1);
  });

  it('not interactive: prints the URL (JSON with --json) and does not finish', async () => {
    const { fetch, calls } = fakeFetch(defaultRoute);
    const r = await hb(['connect', 'claude'], fetch);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(URL_);
    expect(r.stdout).toContain('hb connect claude --code-stdin');
    const json = await hb(['connect', 'claude', '--json'], fetch);
    expect(JSON.parse(json.stdout)).toEqual({ authorizeUrl: URL_, expiresAt: '2026-12-17T09:10:00.000Z' });
    expect(calls.every((c) => c.path === '/connections/claude/start')).toBe(true);
  });

  it('--code-stdin reads the code from stdin and only finishes', async () => {
    const { fetch, calls } = fakeFetch(defaultRoute);
    const r = await hb(['connect', 'claude', '--code-stdin'], fetch, { readStdin: async () => `${CODE}\n` });
    expect(r.code).toBe(0);
    expect(calls).toEqual([{ method: 'POST', path: '/connections/claude/finish', body: { code: CODE } }]);
  });

  it('API errors have their own copy: expired code, switched-off feature', async () => {
    const expired = fakeFetch((call) =>
      call.path.endsWith('/finish') ? error(400, 'CLAUDE_OAUTH_STATE_INVALID') : defaultRoute(call),
    );
    const r = await hb(['connect', 'claude', '--code-stdin'], expired.fetch, {
      readStdin: async () => CODE,
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('hb connect claude ile yeniden başlat');
    const off = fakeFetch(() => error(403, 'FEATURE_NOT_AVAILABLE'));
    const o = await hb(['connect', 'claude'], off.fetch, { prompter: prompter({ secret: CODE }) }, { tty: true });
    expect(o.code).toBe(3);
    expect(o.stderr).toContain('henüz kullanıma açık değil');
  });
});

describe('hb connections', () => {
  it('lists the connection; --json prints the API objects', async () => {
    const { fetch } = fakeFetch(defaultRoute);
    const r = await hb(['connections'], fetch);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Claude Code');
    expect(r.stdout).toContain('ayse@example.com');
    expect(r.stdout).toContain('henüz yok');
    const json = await hb(['connections', '--json'], fetch);
    expect(JSON.parse(json.stdout)).toEqual([CONNECTION]);
  });

  it('empty list and needs_reauth warning', async () => {
    const empty = fakeFetch((call) => (call.path === '/connections' ? jsonResponse(200, { data: [] }) : undefined));
    expect((await hb(['connections'], empty.fetch)).stdout).toContain('Bağlantı yok');
    const reauth = fakeFetch((call) =>
      call.path === '/connections'
        ? jsonResponse(200, { data: [{ ...CONNECTION, status: 'needs_reauth' }] })
        : undefined,
    );
    const r = await hb(['connections', '--lang', 'en'], reauth.fetch);
    expect(r.stdout).toContain('needs reconnecting');
    expect(r.stderr).toContain('Connect again: hb connect claude');
  });
});

describe('hb disconnect claude', () => {
  it('asks first; "no" keeps the connection', async () => {
    const { fetch, calls } = fakeFetch(defaultRoute);
    const ask = prompter({ confirm: false });
    const r = await hb(['disconnect', 'claude'], fetch, { prompter: ask }, { tty: true });
    expect(r.code).toBe(0);
    expect(ask.asked[0]).toContain('kesilsin mi');
    expect(calls).toHaveLength(0);
  });

  it('needs --yes when not interactive; with it sends DELETE', async () => {
    const { fetch, calls } = fakeFetch(defaultRoute);
    const refused = await hb(['disconnect', 'claude'], fetch);
    expect(refused.code).toBe(2);
    expect(calls).toHaveLength(0);
    const r = await hb(['disconnect', 'claude', '--yes', '--json'], fetch);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ provider: 'claude', disconnected: true });
    expect(calls).toEqual([{ method: 'DELETE', path: '/connections/claude', body: undefined }]);
  });

  it('nothing to disconnect: CLAUDE_CONNECTION_NOT_FOUND exits 4', async () => {
    const { fetch } = fakeFetch(() => error(404, 'CLAUDE_CONNECTION_NOT_FOUND'));
    const r = await hb(['disconnect', 'claude', '-y'], fetch);
    expect(r.code).toBe(4);
    expect(r.stderr).toContain('Bağlı bir Claude Code girişin yok');
  });
});

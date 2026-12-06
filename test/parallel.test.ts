import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, fakeSnapshot, type FakeApiOptions } from './fake-api';
import { TEST_KEY, runCli, type RunResult } from './helpers';

/** `hb machines create --from-snapshot --count`, `hb run --agents` and `hb runs compare`. */
let dir: string;
let api: FakeApi;

async function startApi(options: FakeApiOptions = {}): Promise<FakeApi> {
  api = await new FakeApi(options).start();
  api.snapshots = [fakeSnapshot({ name: 'baz' })];
  return api;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hb-parallel-'));
});

afterEach(async () => {
  await api?.stop();
  await rm(dir, { recursive: true, force: true });
});

function hb(argv: string[]): Promise<RunResult> {
  return runCli(argv, {
    env: {
      HADRONBOX_CONFIG_DIR: dir,
      HADRONBOX_API_URL: api.url,
      HADRONBOX_CREDENTIAL_STORE: 'file',
      HADRONBOX_API_KEY: TEST_KEY,
    },
  });
}

function errorOf(result: RunResult): { code: string; message: string } {
  return (JSON.parse(result.stdout) as { error: { code: string; message: string } }).error;
}

const FANOUT = ['machines', 'create', '--from-snapshot', 'baz', '--count'];

describe('hb machines create --count', () => {
  it('opens the machines in one request and prints only the names on stdout', async () => {
    await startApi({ quotaLimit: 5 });
    const r = await hb([...FANOUT, '2', '--prefix', 'deney']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim().split('\n')).toEqual(['deney-1', 'deney-2']);
    expect(r.stderr).toContain('2 makineden 2 tanesi açıldı');
    expect(r.stderr).toContain('Tahmini maliyet: saatte yaklaşık 9,60 TL');
    const post = api.requests.find((x) => x.method === 'POST' && x.url.endsWith('/fanout'));
    expect(post?.url).toBe(`/snapshots/${api.snapshots[0]!.snapshotId}/fanout`);
    expect(post?.body).toEqual({ count: 2, namePrefix: 'deney', allOrNothing: true });
    expect(api.machines.map((m) => m.name)).toEqual(['deney-1', 'deney-2']);
  });

  it('defaults the prefix to the server side and sends the size', async () => {
    await startApi({ quotaLimit: 5 });
    const r = await hb([...FANOUT, '1', '--size', 'medium']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('baz-1');
    const post = api.requests.find((x) => x.url.endsWith('/fanout'));
    expect(post?.body).toEqual({ count: 1, size: 'medium', allOrNothing: true });
  });

  it('opens nothing and names the requested and available machines when they do not all fit', async () => {
    await startApi({ quotaLimit: 2 });
    const r = await hb([...FANOUT, '5']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('5 makine istendi');
    expect(r.stderr).toContain('aynı anda en fazla 2 makine');
    expect(r.stderr).toContain('--partial');
    expect(api.machines).toHaveLength(0);
  });

  it('--partial opens as many as fit, lists the rest and exits 6', async () => {
    await startApi({ quotaLimit: 2 });
    const r = await hb([...FANOUT, '4', '--partial']);
    expect(r.code).toBe(6);
    expect(r.stdout.trim().split('\n')).toEqual(['baz-1', 'baz-2']);
    expect(r.stderr).toContain('4 makineden 2 tanesi açıldı');
    expect(r.stderr).toContain('baz-3 (PLAN_LIMIT_MACHINES)');
    const post = api.requests.find((x) => x.url.endsWith('/fanout'));
    expect(post?.body).toEqual({ count: 4, allOrNothing: false });
    expect(api.machines).toHaveLength(2);
  });

  it('--json prints the raw fan-out result, failures included', async () => {
    await startApi({ quotaLimit: 1 });
    const r = await hb([...FANOUT, '3', '--partial', '--json']);
    expect(r.code).toBe(6);
    const out = JSON.parse(r.stdout) as {
      requested: number;
      created: Array<{ name: string }>;
      failed: Array<{ name: string; code: string }>;
    };
    expect(out.requested).toBe(3);
    expect(out.created.map((m) => m.name)).toEqual(['baz-1']);
    expect(out.failed.map((f) => f.name)).toEqual(['baz-2', 'baz-3']);
  });

  it('names the balance when the credit does not cover the machines', async () => {
    await startApi({ quotaLimit: 5, creditExhausted: true });
    const r = await hb([...FANOUT, '3']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('bakiyen en fazla 0 makineyi başlatmaya yetiyor');
    expect(api.machines).toHaveLength(0);
  });

  it('refuses bad input before any request', async () => {
    await startApi({ quotaLimit: 5 });
    const cases: Array<[string[], string]> = [
      [[...FANOUT, '0', '--json'], 'INVALID_OPTION_VALUE'],
      [[...FANOUT, '11', '--json'], 'INVALID_OPTION_VALUE'],
      [[...FANOUT, 'x', '--json'], 'INVALID_OPTION_VALUE'],
      [[...FANOUT, '2', '--prefix', 'Deney', '--json'], 'INVALID_OPTION_VALUE'],
      [['machines', 'create', '--count', '2', '--json'], 'MISSING_ARGUMENT'],
      [['machines', 'create', '--from-snapshot', 'baz', '--prefix', 'a', '--json'], 'MISSING_ARGUMENT'],
      [['machines', 'create', '--from-snapshot', 'baz', '--partial', '--json'], 'MISSING_ARGUMENT'],
      [['machines', 'create', 'web', '--from-snapshot', 'baz', '--count', '2', '--json'], 'CONFLICTING_OPTIONS'],
      [[...FANOUT, '2', '--no-auto-pause', '--json'], 'CONFLICTING_OPTIONS'],
    ];
    for (const [argv, code] of cases) {
      const r = await hb(argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(errorOf(r).code, argv.join(' ')).toBe(code);
    }
    expect(api.requests.filter((x) => x.method === 'POST')).toHaveLength(0);
  });
});

const RUN = ['run', '--repo', 'https://github.com/acme/web', '--task', 'Fix the failing test'];

describe('hb run --agents', () => {
  it('creates a comparison, prints only its id and sends the agent list', async () => {
    await startApi({ quotaLimit: 4 });
    const r = await hb([...RUN, '--agents', 'claude-code,codex', '--secret', 'ANTHROPIC_API_KEY', '--destroy']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toMatch(/^rgrp_[0-9]{32}$/);
    expect(r.stderr).toContain(`hb runs compare ${r.stdout.trim()}`);
    const post = api.requests.find((x) => x.method === 'POST' && x.url === '/agent-run-groups');
    expect(post?.body).toEqual({
      repoUrl: 'https://github.com/acme/web',
      task: 'Fix the failing test',
      agents: ['claude-code', 'codex'],
      secrets: ['ANTHROPIC_API_KEY'],
      destroyOnFinish: true,
    });
    expect(api.requests.some((x) => x.url === '/agent-runs')).toBe(false);
  });

  it('explains the machine limit for three agents on a two-machine limit', async () => {
    await startApi({ quotaLimit: 2 });
    const r = await hb([...RUN, '--agents', 'claude-code,codex,aider']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('aynı anda en fazla 2 makine');
    expect(r.stderr).toContain('3 makine istendi');
    expect(api.groups).toHaveLength(0);
  });

  it('refuses a bad agent list, --agent together with --agents and --follow before any request', async () => {
    await startApi({ quotaLimit: 4 });
    const cases: Array<[string[], string]> = [
      [[...RUN, '--agents', 'codex', '--json'], 'AGENTS_INVALID'],
      [[...RUN, '--agents', 'codex,codex', '--json'], 'AGENTS_INVALID'],
      [[...RUN, '--agents', 'codex,nope', '--json'], 'AGENTS_INVALID'],
      [[...RUN, '--agents', 'a,b,c,d,e', '--json'], 'AGENTS_INVALID'],
      [[...RUN, '--agent', 'codex', '--agents', 'codex,aider', '--json'], 'CONFLICTING_OPTIONS'],
      [[...RUN, '--agents', 'codex,aider', '--follow', '--json'], 'CONFLICTING_OPTIONS'],
      [[...RUN, '--json'], 'MISSING_ARGUMENT'],
    ];
    for (const [argv, code] of cases) {
      const r = await hb(argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(errorOf(r).code, argv.join(' ')).toBe(code);
    }
    expect(api.requests.filter((x) => x.method === 'POST')).toHaveLength(0);
  });
});

describe('hb runs compare', () => {
  it('shows the runs side by side with duration, cost, files and the diff summary', async () => {
    await startApi({ quotaLimit: 4 });
    const started = await hb([...RUN, '--agents', 'claude-code,codex']);
    const id = started.stdout.trim();
    const group = api.groups[0]!;
    group.status = 'finished';
    group.totalCostKurus = 350;
    Object.assign(group.runs[1]!, {
      status: 'succeeded',
      durationSeconds: 125,
      costKurus: 350,
      exitCode: 0,
      changedFiles: 3,
      diffStat: ' a.ts | 2 +-\n 3 files changed, 5 insertions(+), 1 deletion(-)',
    });
    const r = await hb(['runs', 'compare', id]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(id);
    expect(r.stdout).toContain('AJAN');
    expect(r.stdout).toContain('claude-code');
    expect(r.stdout).toContain('codex');
    expect(r.stdout).toContain('2 dk 5 sn');
    expect(r.stdout).toContain('3,50 TL');
    expect(r.stdout).toContain('3 files changed, 5 insertions(+), 1 deletion(-)');
    expect(r.stdout).toContain('bitti');
  });

  it('prints the raw group with --json', async () => {
    await startApi({ quotaLimit: 4 });
    const id = (await hb([...RUN, '--agents', 'claude-code,codex'])).stdout.trim();
    const r = await hb(['runs', 'compare', id, '--json']);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout) as { runs?: unknown[]; data?: { runs: unknown[] } };
    expect(out.runs ?? out.data?.runs).toHaveLength(2);
  });

  it('rejects a malformed id before any request and maps a missing group to exit 4', async () => {
    await startApi();
    const bad = await hb(['runs', 'compare', 'run_1', '--json']);
    expect(bad.code).toBe(2);
    expect(errorOf(bad).code).toBe('GROUP_ID_INVALID');
    const missing = await hb(['runs', 'compare', `rgrp_${'0'.repeat(32)}`, '--json']);
    expect(missing.code).toBe(4);
    expect(errorOf(missing).code).toBe('AGENT_RUN_GROUP_NOT_FOUND');
    const none = await hb(['runs', 'compare', '--json']);
    expect(none.code).toBe(2);
    expect(errorOf(none).code).toBe('MISSING_ARGUMENT');
  });
});

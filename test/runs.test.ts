import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RUN_FOLLOW } from '../src/commands/runs';
import { FakeApi, fakeRun, type FakeApiOptions } from './fake-api';
import { TEST_KEY, runCli, type RunResult } from './helpers';

let dir: string;
let api: FakeApi;
const defaults = { ...RUN_FOLLOW };

async function startApi(options: FakeApiOptions = {}): Promise<FakeApi> {
  api = await new FakeApi(options).start();
  return api;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hb-runs-'));
  RUN_FOLLOW.intervalMs = 5;
});

afterEach(async () => {
  Object.assign(RUN_FOLLOW, defaults);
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

const START = [
  'run',
  '--repo',
  'https://github.com/acme/web',
  '--task',
  'Fix the failing test',
  '--agent',
  'claude-code',
];

function errorCode(result: RunResult): string {
  return (JSON.parse(result.stdout) as { error: { code: string } }).error.code;
}

describe('hb run', () => {
  it('starts a run, prints only the run id on stdout and sends the secret NAMES', async () => {
    await startApi();
    const r = await hb([
      ...START,
      '--secret',
      'ANTHROPIC_API_KEY',
      '--secret',
      'EXTRA_KEY',
      '--branch',
      'dev',
      '--size',
      'medium',
      '--timeout',
      '20',
      '--destroy',
    ]);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toMatch(/^run_[0-9]{32}$/);
    expect(r.stderr).toContain('hb runs show');
    const post = api.requests.find((x) => x.method === 'POST' && x.url === '/agent-runs');
    expect(post?.body).toEqual({
      repoUrl: 'https://github.com/acme/web',
      task: 'Fix the failing test',
      agent: 'claude-code',
      branch: 'dev',
      secrets: ['ANTHROPIC_API_KEY', 'EXTRA_KEY'],
      size: 'medium',
      timeoutMinutes: 20,
      destroyOnFinish: true,
    });
  });

  it('--json is the raw run object', async () => {
    await startApi();
    const r = await hb([...START, '--json']);
    const body = JSON.parse(r.stdout) as { status: string; secrets: string[] };
    expect(body.status).toBe('queued');
    expect(body.secrets).toEqual([]);
  });

  it('reads the task from a file with @file', async () => {
    await startApi();
    const file = path.join(dir, 'task.md');
    await writeFile(file, '  Long task from a file\n');
    const r = await hb(['run', '--repo', 'https://github.com/acme/web', '--task', `@${file}`, '--agent', 'codex']);
    expect(r.code).toBe(0);
    const post = api.requests.find((x) => x.method === 'POST' && x.url === '/agent-runs');
    expect((post?.body as { task: string }).task).toBe('Long task from a file');
  });

  it('a missing task file is exit 4; an oversized task and bad values are exit 2 and never reach the API', async () => {
    await startApi();
    const missing = await hb([
      'run',
      '--repo',
      'https://github.com/acme/web',
      '--task',
      `@${path.join(dir, 'nope.md')}`,
      '--agent',
      'codex',
      '--json',
    ]);
    expect(missing.code).toBe(4);
    const long = await hb([
      'run',
      '--repo',
      'https://github.com/acme/web',
      '--task',
      'x'.repeat(8001),
      '--agent',
      'codex',
      '--json',
    ]);
    expect(long.code).toBe(2);
    expect(errorCode(long)).toBe('RUN_TASK_TOO_LONG');
    const timeout = await hb([...START, '--timeout', '61', '--json']);
    expect(timeout.code).toBe(2);
    const agent = await hb([
      'run',
      '--repo',
      'https://github.com/acme/web',
      '--task',
      'x',
      '--agent',
      'nope',
      '--json',
    ]);
    expect(agent.code).toBe(2);
    const noRepo = await hb(['run', '--task', 'x', '--agent', 'codex', '--json']);
    expect(noRepo.code).toBe(2);
    expect(api.requests.filter((x) => x.url === '/agent-runs')).toHaveLength(0);
  });

  it('maps the API refusals: REPO_URL_INVALID (2), AGENT_RUN_LIMIT (6), AGENT_RUNS_DISABLED (4)', async () => {
    await startApi();
    const repo = await hb(['run', '--repo', 'https://example.com/a/b', '--task', 'x', '--agent', 'codex', '--json']);
    expect(repo.code).toBe(2);
    expect(errorCode(repo)).toBe('REPO_URL_INVALID');
    await api.stop();
    await startApi({ runLimitFull: true });
    const limit = await hb([...START, '--json']);
    expect(limit.code).toBe(6);
    expect(errorCode(limit)).toBe('AGENT_RUN_LIMIT');
    await api.stop();
    await startApi({ runsDisabled: true });
    const off = await hb([...START, '--json']);
    expect(off.code).toBe(4);
    expect(errorCode(off)).toBe('AGENT_RUNS_DISABLED');
  });

  it('--follow shows the status changes on stderr, streams the output on stdout and exits 0 on success', async () => {
    await startApi();
    const r = await hb([...START, '--follow']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('hello from the agent\n');
    expect(r.stdout).toContain('Çıkış kodu');
    expect(r.stderr).toContain('Durum: sırada');
    expect(r.stderr).toContain('Durum: çalışıyor');
  });

  it('--follow falls back to the stored tail when the live output is not available', async () => {
    await startApi({ runOutputUnavailable: true });
    const r = await hb([...START, '--follow']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('all done');
  });

  it.each([
    ['failed', 6, 'AGENT_RUN_FAILED'],
    ['timed_out', 6, 'AGENT_RUN_TIMED_OUT'],
  ] as const)('--follow on a run that ends %s exits %i with %s', async (ends, exit, code) => {
    await startApi({ runEnds: ends });
    const r = await hb([...START, '--follow', '--json']);
    expect(r.code).toBe(exit);
    const doc = JSON.parse(r.stdout) as { status?: string; error?: { code: string } };
    // One JSON document: the run result is printed, the error goes to stderr in human form.
    expect(doc.status).toBe(ends);
    expect(r.stderr).toContain(code);
  });

  it('--follow --json streams nothing and prints one document', async () => {
    await startApi();
    const r = await hb([...START, '--follow', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ status: 'succeeded', exitCode: 0 });
    expect(r.stdout).not.toContain('hello from the agent');
  });
});

describe('hb runs', () => {
  it('ls: empty hint, table, filters and --json', async () => {
    await startApi();
    const empty = await hb(['runs', 'ls']);
    expect(empty.stdout).toContain('Henüz ajan çalıştırman yok');
    api.runs = [
      fakeRun({ agent: 'codex', status: 'running' }),
      fakeRun({ status: 'failed', failureReason: 'clone_failed' }),
    ];
    const table = await hb(['runs', 'ls']);
    expect(table.stdout).toContain('KİMLİK');
    expect(table.stdout).toContain('github.com/acme/web');
    expect(table.stdout).toContain('çalışıyor');
    const filtered = await hb(['runs', 'ls', '--status', 'running', '--json']);
    expect(JSON.parse(filtered.stdout) as unknown[]).toHaveLength(1);
    expect(api.requests.some((x) => x.url.includes('status=running'))).toBe(true);
    const bad = await hb(['runs', 'ls', '--limit', '0']);
    expect(bad.code).toBe(2);
  });

  it('show: a summary with the result and diff stat; an unknown id is exit 4; a malformed id is exit 2', async () => {
    await startApi();
    const run = fakeRun({ secrets: ['ANTHROPIC_API_KEY'] });
    api.runs = [run];
    const shown = await hb(['runs', 'show', run.id]);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain('ANTHROPIC_API_KEY');
    expect(shown.stdout).toContain('a.ts | 2 +-');
    const missing = await hb(['runs', 'show', `run_${'f'.repeat(32)}`, '--json']);
    expect(missing.code).toBe(4);
    expect(errorCode(missing)).toBe('AGENT_RUN_NOT_FOUND');
    const malformed = await hb(['runs', 'show', '../../me', '--json']);
    expect(malformed.code).toBe(2);
    expect(errorCode(malformed)).toBe('RUN_ID_INVALID');
    expect(api.requests.some((x) => x.url.includes('..'))).toBe(false);
  });

  it('cancel: accepted for an active run, 409 (exit 6) for a finished one', async () => {
    await startApi();
    const active = fakeRun({ status: 'running' });
    const done = fakeRun({ status: 'succeeded' });
    api.runs = [active, done];
    const ok = await hb(['runs', 'cancel', active.id]);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain('İptal istendi');
    const late = await hb(['runs', 'cancel', done.id, '--json']);
    expect(late.code).toBe(6);
    expect(errorCode(late)).toBe('AGENT_RUN_NOT_CANCELLABLE');
  });

  it('logs: the stored tail of a finished run, the live stream of a running one', async () => {
    await startApi();
    const done = fakeRun({ outputTail: 'tail text\n' });
    const live = fakeRun({ status: 'running', finishedAt: null, exitCode: null, outputTail: null });
    api.runs = [done, live];
    api.advancing.add(live.id);
    const finished = await hb(['runs', 'logs', done.id]);
    expect(finished.code).toBe(0);
    expect(finished.stdout).toBe('tail text\n');
    const streaming = await hb(['runs', 'logs', live.id]);
    expect(streaming.stdout).toContain('hello from the agent');
    const json = await hb(['runs', 'logs', done.id, '--json']);
    expect(JSON.parse(json.stdout)).toEqual({ id: done.id, status: 'succeeded', output: 'tail text\n' });
  });

  it('prints English with --lang en', async () => {
    await startApi();
    const r = await hb(['--lang', 'en', 'runs', 'ls']);
    expect(r.stdout).toContain('You have no agent runs yet');
  });
});

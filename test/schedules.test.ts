import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hasFiveCronFields, parseSchedule, parseScheduleRun } from '../src/api/schedules';
import { renderAgentSchedules, renderRuns, renderSchedules } from '../src/commands/schedules';
import type { FetchLike } from '../src/http/client';
import { fakeMachine, toResponse } from './fake-api';
import { TEST_KEY, jsonResponse, runCli, type RunResult } from './helpers';

const FAKE_TRIGGER_TOKEN = `hbt_${randomBytes(6).toString('hex')}`;

const machine = fakeMachine({ name: 'web' });
const LIST = `/sandboxes/${machine.sandboxId}/schedules`;
const ID = `sch_${'a'.repeat(32)}`;
const ID2 = `sch_${'b'.repeat(32)}`;

const JOB = {
  id: ID,
  sandboxId: machine.sandboxId,
  sandboxName: 'web',
  name: 'yedek',
  cron: '0 3 * * *',
  command: 'npm run backup',
  timeoutMinutes: 30,
  enabled: true,
  disabledReason: null,
  consecutiveFailures: 0,
  lastRunAt: '2026-12-04T00:00:00.000Z',
  lastStatus: 'succeeded',
  nextRunAt: '2026-12-05T00:00:00.000Z',
  triggerEnabled: false,
  triggerUrl: null,
  triggerTokenRotatedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};
const BROKEN = {
  ...JOB,
  id: ID2,
  name: 'bozuk',
  enabled: false,
  disabledReason: 'consecutive_failures',
  consecutiveFailures: 3,
  lastStatus: 'failed',
};
const JOBS = [JOB, BROKEN];

const RUN = {
  id: 'run_1',
  scheduleId: ID,
  trigger: 'cron',
  status: 'failed',
  exitCode: 2,
  durationMs: 1500,
  errorCode: 'EXIT_NONZERO',
  outputTail: 'boom ***',
  startedAt: '2026-12-04T00:00:00.000Z',
  finishedAt: '2026-12-04T00:00:02.000Z',
};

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
const lines = (calls: Call[]): string[] => apiCalls(calls).map((c) => `${c.method} ${c.path}`);

describe('renderSchedules / renderRuns', () => {
  it('one row per job with cron, next run, last status and state; the disabled reason is visible', () => {
    const tr = renderSchedules(JOBS.map(parseSchedule), 'tr');
    expect(tr).toContain('SONRAKİ');
    expect(tr).toMatch(/yedek\s+0 3 \* \* \*/);
    expect(tr).toMatch(/bozuk .*başarısız\s+devre dışı \(üst üste başarısız\)/);
    expect(renderSchedules(JOBS.map(parseSchedule), 'en')).toContain('disabled (failed in a row)');
  });

  it('an empty list points to hb schedules add; runs show status, exit code and seconds', () => {
    expect(renderSchedules([], 'tr')).toContain('hb schedules add <makine> <ad> --cron');
    const runs = renderRuns([parseScheduleRun(RUN)], 'en');
    expect(runs).toMatch(/scheduler\s+failed\s+2\s+1\.5/);
    expect(renderRuns([], 'en')).toBe('This job has not run yet.');
  });

  it('checks for five cron fields only (the API owns the rest)', () => {
    expect(hasFiveCronFields('0 3 * * *')).toBe(true);
    expect(hasFiveCronFields('*/5 * * *')).toBe(false);
  });
});

describe('hb schedules ls', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'GET' && call.path === LIST ? jsonResponse(200, { data: JOBS }) : undefined;

  it('lists the jobs and prints the raw API objects with --json', async () => {
    const { fetch } = fakeFetch(route);
    const result = await hb(['schedules', 'ls', 'web'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(ID);
    const json = await hb(['schedules', 'ls', 'web', '--json'], fetch);
    expect(JSON.parse(json.stdout)).toEqual(JOBS);
  });

  it('needs the machine; an unknown machine is MACHINE_NOT_FOUND (exit 4)', async () => {
    const { fetch } = fakeFetch(route);
    expect((await hb(['schedules', 'ls'], fetch)).code).toBe(2);
    expect((await hb(['schedules', 'ls', 'nope'], fetch)).code).toBe(4);
  });
});

describe('hb schedules add', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'POST' && call.path === LIST
      ? jsonResponse(201, { data: { ...JOB, ...(call.body as object) } })
      : undefined;

  it('posts name, cron, command (after "--") and timeout; prints the new id', async () => {
    const { fetch, calls } = fakeFetch(route);
    const result = await hb(
      ['schedules', 'add', 'web', 'yedek', '--cron', '0  3 * * *', '--timeout', '10', '--', 'npm run backup'],
      fetch,
    );
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(ID);
    expect(apiCalls(calls)[0]?.body).toEqual({
      name: 'yedek',
      cron: '0 3 * * *',
      command: 'npm run backup',
      timeoutMinutes: 10,
    });
  });

  it('refuses a missing cron, a short cron, a bad timeout and both --command and "--" before any request', async () => {
    const { fetch, calls } = fakeFetch(route);
    expect((await hb(['schedules', 'add', 'web', 'yedek', '--', 'ls'], fetch)).code).toBe(2);
    expect((await hb(['schedules', 'add', 'web', 'yedek', '--cron', '0 3 * *', '--', 'ls'], fetch)).code).toBe(2);
    expect(
      (await hb(['schedules', 'add', 'web', 'yedek', '--cron', '0 3 * * *', '--timeout', '90', '--', 'ls'], fetch))
        .code,
    ).toBe(2);
    expect(
      (await hb(['schedules', 'add', 'web', 'yedek', '--cron', '0 3 * * *', '--command', 'ls', '--', 'ls'], fetch))
        .code,
    ).toBe(2);
    expect(await hb(['schedules', 'add', 'web', 'yedek', '--cron', '0 3 * * *'], fetch)).toMatchObject({ code: 2 });
    expect(lines(calls)).toEqual([]);
  });

  it.each([
    ['SCHEDULE_CRON_INVALID', 400, '15 dakika'],
    ['SCHEDULE_LIMIT', 409, 'en fazla 5'],
    ['SCHEDULE_NEW_ORGANIZATION', 403, 'ilk 7 gün'],
  ])('%s keeps its own copy', async (code, status, text) => {
    const { fetch } = fakeFetch(() => error(status, code));
    const result = await hb(['schedules', 'add', 'web', 'yedek', '--cron', '* * * * *', '--', 'ls'], fetch);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(text);
  });
});

describe('hb schedules rm / run / runs / enable / disable', () => {
  it('a job is named by its id or as machine/name (looked up in the machine list)', async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.method === 'GET' && call.path === LIST) return jsonResponse(200, { data: JOBS });
      if (call.method === 'POST' && call.path === `/schedules/${ID}/run`) {
        return jsonResponse(201, { data: { ...RUN, status: 'running', trigger: 'manual' } });
      }
      return undefined;
    });
    const byName = await hb(['schedules', 'run', 'web/yedek'], fetch);
    expect(byName.code).toBe(0);
    expect(byName.stdout).toContain('hb schedules runs');
    const byId = await hb(['schedules', 'run', ID], fetch);
    expect(byId.code).toBe(0);
    expect(lines(calls)).toEqual([`GET ${LIST}`, `POST /schedules/${ID}/run`, `POST /schedules/${ID}/run`]);
    expect((await hb(['schedules', 'run', 'web/yok'], fetch)).code).toBe(4);
    // A name without a slash is an agent job: looked up in GET /schedules?kind=agent, never in a machine list.
    expect((await hb(['schedules', 'run', '/yedek'], fetch)).code).toBe(2);
  });

  it('rm needs --yes without a terminal (exit 2, nothing sent); with --yes it deletes', async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.method === 'DELETE' && call.path === `/schedules/${ID}` ? new Response(null, { status: 204 }) : undefined,
    );
    expect((await hb(['schedules', 'rm', ID], fetch)).code).toBe(2);
    expect(lines(calls)).toEqual([]);
    const done = await hb(['schedules', 'rm', ID, '--yes'], fetch);
    expect(done.code).toBe(0);
    expect(lines(calls)).toEqual([`DELETE /schedules/${ID}`]);
  });

  it('runs lists the history; --output prints the latest output tail', async () => {
    const { fetch } = fakeFetch((call) =>
      call.method === 'GET' && call.path === `/schedules/${ID}/runs` ? jsonResponse(200, { data: [RUN] }) : undefined,
    );
    const table = await hb(['schedules', 'runs', ID], fetch);
    expect(table.code).toBe(0);
    expect(table.stdout).toMatch(/zamanlayıcı\s+başarısız\s+2\s+1\.5/);
    const output = await hb(['schedules', 'runs', ID, '--output'], fetch);
    expect(output.stdout).toBe('boom ***\n');
    expect(JSON.parse((await hb(['schedules', 'runs', ID, '--json'], fetch)).stdout)).toEqual([RUN]);
  });

  it('enable and disable PATCH only the enabled flag', async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.method === 'PATCH' && call.path === `/schedules/${ID}`
        ? jsonResponse(200, { data: { ...JOB, ...(call.body as object) } })
        : undefined,
    );
    expect((await hb(['schedules', 'disable', ID], fetch)).code).toBe(0);
    expect((await hb(['schedules', 'enable', ID], fetch)).code).toBe(0);
    expect(apiCalls(calls).map((c) => c.body)).toEqual([{ enabled: false }, { enabled: true }]);
  });

  it('an unknown job id is SCHEDULE_NOT_FOUND with the list hint', async () => {
    const { fetch } = fakeFetch(() => error(404, 'SCHEDULE_NOT_FOUND'));
    const result = await hb(['schedules', 'run', ID], fetch);
    expect(result.code).toBe(4);
    expect(result.stderr).toContain('hb schedules ls');
  });
});

const AGENT_JOB = {
  ...JOB,
  id: ID2,
  kind: 'agent',
  sandboxId: null,
  sandboxName: null,
  name: 'haftalik',
  cron: '0 9 * * 1',
  command: null,
  agent: {
    agent: 'claude-code',
    repoUrl: 'https://github.com/acme/web',
    branch: null,
    task: 'Check dependencies',
    size: 'small',
    secrets: ['ANTHROPIC_API_KEY'],
  },
};
const AGENT_LIST = '/schedules?kind=agent';

describe('agent jobs', () => {
  it('parses a job without a machine or a command and keeps the agent part', () => {
    const job = parseSchedule(AGENT_JOB);
    expect(job.kind).toBe('agent');
    expect(job.sandboxId).toBeNull();
    expect(job.command).toBeNull();
    expect(job.agent).toMatchObject({ agent: 'claude-code', secrets: ['ANTHROPIC_API_KEY'] });
    expect(parseSchedule(JOB).kind).toBe('command');
  });

  it('renders the agent jobs with agent and repository; an empty list points to add-agent', () => {
    const table = renderAgentSchedules([parseSchedule(AGENT_JOB)], 'en');
    expect(table).toMatch(/haftalik\s+0 9 \* \* 1\s+claude-code\s+github\.com\/acme\/web/);
    expect(renderAgentSchedules([], 'tr')).toContain('hb schedules add-agent');
  });

  it('shows the agent run and the pull request of a history row only when there is one', () => {
    const plain = renderRuns([parseScheduleRun(RUN)], 'en');
    expect(plain).not.toContain('AGENT RUN');
    const linked = renderRuns(
      [parseScheduleRun({ ...RUN, agentRunId: 'run_agent_1', prUrl: 'https://github.com/acme/web/pull/7' })],
      'en',
    );
    expect(linked).toContain('AGENT RUN');
    expect(linked).toContain('run_agent_1');
    expect(linked).toContain('https://github.com/acme/web/pull/7');
  });

  it('ls --agent lists the organization agent jobs and takes no machine', async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.method === 'GET' && call.path === AGENT_LIST ? jsonResponse(200, { data: [AGENT_JOB] }) : undefined,
    );
    const result = await hb(['schedules', 'ls', '--agent'], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('haftalik');
    expect(lines(calls)).toEqual([`GET ${AGENT_LIST}`]);
    expect((await hb(['schedules', 'ls', 'web', '--agent'], fetch)).code).toBe(2);
  });

  it('add-agent posts kind agent with the typed fields and the secret NAMES', async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.method === 'POST' && call.path === '/schedules'
        ? jsonResponse(201, { data: { ...AGENT_JOB, id: ID } })
        : undefined,
    );
    const result = await hb(
      [
        'schedules', 'add-agent', 'haftalik', '--cron', '0  9 * * 1',
        '--repo', 'https://github.com/acme/web', '--task', 'Check dependencies', '--agent', 'claude-code',
        '--secret', 'ANTHROPIC_API_KEY', '--size', 'medium', '--timeout', '20',
      ],
      fetch,
    );
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(ID);
    expect(apiCalls(calls)[0]?.body).toEqual({
      kind: 'agent',
      name: 'haftalik',
      cron: '0 9 * * 1',
      repoUrl: 'https://github.com/acme/web',
      task: 'Check dependencies',
      agent: 'claude-code',
      size: 'medium',
      secrets: ['ANTHROPIC_API_KEY'],
      timeoutMinutes: 20,
    });
  });

  it('add-agent refuses missing cron, repo, task or agent before any request', async () => {
    const { fetch, calls } = fakeFetch(() => undefined);
    const base = ['schedules', 'add-agent', 'haftalik'];
    const full = ['--cron', '0 9 * * 1', '--repo', 'https://github.com/acme/web', '--task', 'x', '--agent', 'codex'];
    expect((await hb([...base, ...full.slice(2)], fetch)).code).toBe(2);
    expect((await hb([...base, ...full.slice(0, 2), ...full.slice(4)], fetch)).code).toBe(2);
    expect((await hb([...base, ...full.slice(0, 4), ...full.slice(6)], fetch)).code).toBe(2);
    expect((await hb([...base, ...full.slice(0, 6)], fetch)).code).toBe(2);
    expect((await hb([...base, ...full, '--timeout', '90'], fetch)).code).toBe(2);
    expect(lines(calls)).toEqual([]);
  });

  it('add-agent keeps the flag-off error copy', async () => {
    const { fetch } = fakeFetch(() => error(409, 'SCHEDULE_AGENT_DISABLED'));
    const result = await hb(
      [
        'schedules', 'add-agent', 'haftalik', '--cron', '0 9 * * 1',
        '--repo', 'https://github.com/acme/web', '--task', 'x', '--agent', 'codex',
      ],
      fetch,
    );
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('Ajan çalıştırma özelliği bu platformda kapalı');
  });

  it('an agent job is named by its name alone (looked up in the agent jobs) or by its id', async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.method === 'GET' && call.path === AGENT_LIST) return jsonResponse(200, { data: [AGENT_JOB] });
      if (call.method === 'POST' && call.path === `/schedules/${ID2}/run`) {
        return jsonResponse(201, { data: { ...RUN, status: 'running', trigger: 'manual' } });
      }
      return undefined;
    });
    expect((await hb(['schedules', 'run', 'haftalik'], fetch)).code).toBe(0);
    expect(lines(calls)).toEqual([`GET ${AGENT_LIST}`, `POST /schedules/${ID2}/run`]);
    expect((await hb(['schedules', 'run', 'yok'], fetch)).code).toBe(4);
  });
});

describe('hb schedules trigger-token', () => {
  const route = (call: Call): Response | undefined =>
    call.method === 'POST' && call.path === `/schedules/${ID}/trigger-token`
      ? jsonResponse(201, {
          data: {
            token: FAKE_TRIGGER_TOKEN,
            triggerUrl: 'https://api.hadronbox.tr/v1/triggers/sch_x',
            rotatedAt: '2026-12-05T00:00:00.000Z',
          },
        })
      : undefined;

  it('writes the token to stdout only and the address to stderr', async () => {
    const { fetch } = fakeFetch(route);
    const result = await hb(['schedules', 'trigger-token', ID], fetch);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(FAKE_TRIGGER_TOKEN);
    expect(result.stderr).toContain('https://api.hadronbox.tr/v1/triggers/sch_x');
    expect(result.stderr).not.toContain(FAKE_TRIGGER_TOKEN);
  });

  it('--json prints the whole answer', async () => {
    const { fetch } = fakeFetch(route);
    const result = await hb(['schedules', 'trigger-token', ID, '--json'], fetch);
    expect(JSON.parse(result.stdout)).toMatchObject({ token: FAKE_TRIGGER_TOKEN });
  });
});

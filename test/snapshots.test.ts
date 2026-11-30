import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SNAPSHOT_WAIT } from '../src/commands/snapshots';
import { FakeApi, fakeMachine, fakeSnapshot, type FakeApiOptions } from './fake-api';
import { TEST_KEY, runCli, type RunResult } from './helpers';

let dir: string;
let api: FakeApi;
const defaults = { ...SNAPSHOT_WAIT };

async function startApi(options: FakeApiOptions = {}): Promise<FakeApi> {
  api = await new FakeApi(options).start();
  return api;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hb-snap-'));
  SNAPSHOT_WAIT.intervalMs = 5;
});

afterEach(async () => {
  Object.assign(SNAPSHOT_WAIT, defaults);
  await api?.stop();
  await rm(dir, { recursive: true, force: true });
});

function hb(argv: string[], options: { tty?: boolean } = {}): Promise<RunResult> {
  return runCli(
    argv,
    {
      env: {
        HADRONBOX_CONFIG_DIR: dir,
        HADRONBOX_API_URL: api.url,
        HADRONBOX_CREDENTIAL_STORE: 'file',
        HADRONBOX_API_KEY: TEST_KEY,
      },
    },
    options,
  );
}

function body(result: RunResult): { error: { code: string }; [key: string]: unknown } {
  return JSON.parse(result.stdout) as { error: { code: string } };
}

describe('hb snapshots ls', () => {
  it('shows an empty hint, a table and the raw API objects with --json', async () => {
    await startApi();
    const empty = await hb(['snapshots', 'ls']);
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain('Henüz snapshot’ın yok');

    api.snapshots = [
      fakeSnapshot({ name: 'web-ilk' }),
      fakeSnapshot({ name: 'web-iki', status: 'creating', sizeBytes: null }),
    ];
    const table = await hb(['snapshots', 'ls']);
    expect(table.stdout).toContain('web-ilk');
    expect(table.stdout).toContain('hazır');
    expect(table.stdout).toContain('alınıyor');
    expect(table.stdout).toContain('1 GiB');

    const json = await hb(['snapshots', 'ls', '--json']);
    const parsed = JSON.parse(json.stdout) as Array<{ name: string; ref: string }>;
    expect(parsed.map((s) => s.ref)).toEqual(['s:web-ilk', 's:web-iki']);
  });
});

describe('hb snapshots create', () => {
  it('queues the snapshot and returns at once with the pending status (name on stdout)', async () => {
    await startApi();
    api.machines = [fakeMachine({ name: 'web' })];
    const r = await hb(['snapshots', 'create', 'web', '--name', 'web-ilk']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('web-ilk\n');
    expect(r.stderr).toContain('durum: bekliyor');
    expect(r.stderr).toContain('--from-snapshot web-ilk');
    const post = api.requests.find((q) => q.method === 'POST' && q.url === '/snapshots');
    expect(post?.body).toEqual({ sandboxId: api.machines[0]?.sandboxId, name: 'web-ilk' });
    expect(api.requests.filter((q) => q.url.startsWith('/snapshots') && q.method === 'GET')).toHaveLength(0);
  });

  it('--wait polls until the snapshot is ready', async () => {
    await startApi();
    api.machines = [fakeMachine({ name: 'web' })];
    const r = await hb(['snapshots', 'create', 'web', '--name', 'web-ilk', '--wait']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('web-ilk\n');
    expect(r.stderr).toContain('Snapshot durumu: alınıyor');
    expect(r.stderr).toContain('Snapshot durumu: hazır');
    expect(api.snapshots[0]?.status).toBe('ready');
  });

  it('--wait --json prints only the final snapshot object', async () => {
    await startApi();
    api.machines = [fakeMachine({ name: 'web' })];
    const r = await hb(['snapshots', 'create', 'web', '--name', 'web-ilk', '--wait', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ name: 'web-ilk', status: 'ready' });
  });

  it('--wait on a failed snapshot exits 6 with SNAPSHOT_FAILED', async () => {
    await startApi({ snapshotEnds: 'failed' });
    api.machines = [fakeMachine({ name: 'web' })];
    const r = await hb(['snapshots', 'create', 'web', '--name', 'web-ilk', '--wait']);
    expect(r.code).toBe(6);
    expect(r.stderr).toContain('kod: SNAPSHOT_FAILED');
    expect(r.stderr).toContain('driver_error');
  });

  it('--wait gives up after the limit (exit 7) and says it keeps running', async () => {
    await startApi();
    api.machines = [fakeMachine({ name: 'web' })];
    SNAPSHOT_WAIT.timeoutMs = 1;
    SNAPSHOT_WAIT.intervalMs = 20;
    const r = await hb(['snapshots', 'create', 'web', '--name', 'web-ilk', '--wait']);
    expect(r.code).toBe(7);
    expect(r.stderr).toContain('kod: SNAPSHOT_WAIT_TIMEOUT');
    expect(r.stderr).toContain('hb snapshots ls');
  });

  it('validates locally (exit 2, nothing sent) and maps API errors', async () => {
    await startApi({ snapshotLimitFull: true });
    api.machines = [fakeMachine({ name: 'web' })];
    const noName = await hb(['snapshots', 'create', 'web']);
    expect(noName.code).toBe(2);
    expect(noName.stderr).toContain('--name');
    const badName = await hb(['snapshots', 'create', 'web', '--name', 'Web_1']);
    expect(badName.code).toBe(2);
    expect(badName.stderr).toContain('kod: INVALID_OPTION_VALUE');
    const noMachine = await hb(['snapshots', 'create', '--name', 'x1']);
    expect(noMachine.code).toBe(2);
    expect(api.requests.filter((q) => q.url.startsWith('/snapshots'))).toHaveLength(0);

    const full = await hb(['snapshots', 'create', 'web', '--name', 'web-ilk']);
    expect(full.code).toBe(5);
    expect(full.stderr).toContain('kod: PLAN_LIMIT_SNAPSHOTS');
    const unknown = await hb(['snapshots', 'create', 'nope', '--name', 'web-ilk']);
    expect(unknown.code).toBe(4);
    expect(unknown.stderr).toContain('kod: MACHINE_NOT_FOUND');
  });
});

describe('hb snapshots rm', () => {
  it('deletes by name or id with --yes; needs --yes without a terminal; unknown → 4', async () => {
    await startApi();
    const keepMe = fakeSnapshot({ name: 'web-ilk' });
    const second = fakeSnapshot({ name: 'web-iki' });
    api.snapshots = [keepMe, second];

    const refused = await hb(['snapshots', 'rm', 'web-ilk']);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('kod: CONFIRMATION_REQUIRED');
    expect(api.requests.some((q) => q.method === 'DELETE')).toBe(false);

    const byName = await hb(['snapshots', 'rm', 'web-ilk', '--yes']);
    expect(byName.code).toBe(0);
    expect(byName.stdout).toBe('Snapshot silindi: web-ilk\n');
    expect(api.requests.find((q) => q.method === 'DELETE')?.url).toBe(`/snapshots/${keepMe.snapshotId}`);

    const byId = await hb(['snapshots', 'rm', second.snapshotId, '--yes', '--json']);
    expect(JSON.parse(byId.stdout)).toMatchObject({ name: 'web-iki', deleted: true });
    expect(api.snapshots).toHaveLength(0);

    const missing = await hb(['snapshots', 'rm', 'nope', '--yes', '--json']);
    expect(missing.code).toBe(4);
    expect(body(missing).error.code).toBe('SNAPSHOT_NOT_FOUND');
  });
});

describe('hb machines create --from-snapshot', () => {
  it('resolves a snapshot name to its id and sends snapshotId', async () => {
    await startApi();
    const snapshot = fakeSnapshot({ name: 'web-ilk' });
    api.snapshots = [snapshot];
    const r = await hb(['machines', 'create', 'web2', '--from-snapshot', 'web-ilk']);
    expect(r.code).toBe(0);
    const post = api.requests.find((q) => q.method === 'POST' && q.url === '/sandboxes');
    expect(post?.body).toMatchObject({ name: 'web2', snapshotId: snapshot.snapshotId });
  });

  it('passes an id through without a lookup; the old --snapshot still works', async () => {
    await startApi();
    const snapshot = fakeSnapshot({ name: 'web-ilk' });
    api.snapshots = [snapshot];
    const r = await hb(['create', 'a1', '--from-snapshot', snapshot.snapshotId]);
    expect(r.code).toBe(0);
    expect(api.requests.some((q) => q.url.startsWith('/snapshots'))).toBe(false);
    const legacy = await hb(['create', 'a2', '--snapshot', snapshot.snapshotId]);
    expect(legacy.code).toBe(0);
  });

  it('refuses --tool and --template together with it before any request (exit 2)', async () => {
    await startApi();
    const tool = await hb(['machines', 'create', 'web2', '--from-snapshot', 'web-ilk', '--tool', 'node']);
    expect(tool.code).toBe(2);
    expect(tool.stderr).toContain('kod: CONFLICTING_OPTIONS');
    expect(tool.stderr).toContain('--tool');
    const template = await hb(['machines', 'create', 'web2', '--from-snapshot', 'web-ilk', '--template', 'standard']);
    expect(template.code).toBe(2);
    expect(api.requests).toHaveLength(0);
  });

  it('unknown name → SNAPSHOT_NOT_FOUND (4) and no machine is created; not-ready snapshot → exit 6', async () => {
    await startApi();
    const missing = await hb(['machines', 'create', 'web2', '--from-snapshot', 'nope']);
    expect(missing.code).toBe(4);
    expect(missing.stderr).toContain('kod: SNAPSHOT_NOT_FOUND');
    expect(api.machines).toHaveLength(0);

    api.snapshots = [fakeSnapshot({ name: 'web-ilk', status: 'creating' })];
    const notReady = await hb(['machines', 'create', 'web2', '--from-snapshot', 'web-ilk']);
    expect(notReady.code).toBe(6);
    expect(notReady.stderr).toContain('kod: SNAPSHOT_NOT_READY');
  });
});

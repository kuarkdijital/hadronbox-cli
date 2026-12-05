import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, type FakeApiOptions } from './fake-api';
import { TEST_KEY, runCli, type RunResult } from './helpers';

let dir: string;
let api: FakeApi;

async function startApi(options: FakeApiOptions = {}): Promise<void> {
  api = await new FakeApi(options).start();
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hb-disk-'));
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

describe('hb disk', () => {
  it('shows the size, the choices and "ücretsiz" above 20 GB', async () => {
    await startApi();
    const r = await hb(['disk']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('20 GB');
    expect(r.stdout).toContain('20 GB, 50 GB, 100 GB');
    expect(r.stdout).toContain('ücretsiz');
    expect(api.paths()).toContain('GET /workspace');
  });

  it('a priced extra size and an unavailable grow', async () => {
    await startApi({
      workspace: {
        exists: true,
        sizeGib: 50,
        pendingSizeGib: null,
        includedGib: 20,
        choices: [20, 50, 100],
        maxSizeGib: 100,
        growAvailable: false,
        unavailableReason: 'host_agent',
        applies: 'next_start',
        extraPricePerGibMonthKurus: 250,
      },
    });
    const r = await hb(['disk']);
    expect(r.stdout).toContain('GB başına ayda 2,50 TL');
    expect(r.stdout).toContain('sunucu güncelleniyor');
  });

  it('grow sends PUT /workspace/size and shows the pending size; --json prints the API body', async () => {
    await startApi();
    const r = await hb(['disk', 'grow', '100']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('100 GB (bir sonraki soğuk açılışta uygulanır)');
    expect(api.requests.at(-1)).toMatchObject({ method: 'PUT', body: { sizeGib: 100 } });
    const json = await hb(['disk', '--json']);
    expect(JSON.parse(json.stdout)).toMatchObject({ pendingSizeGib: 100 });
  });

  it('an unknown size is refused locally; the plan bound and a shrink are API errors', async () => {
    await startApi({
      workspace: {
        exists: true,
        sizeGib: 50,
        pendingSizeGib: null,
        includedGib: 20,
        choices: [20, 50],
        maxSizeGib: 50,
        growAvailable: true,
        unavailableReason: null,
        applies: 'next_start',
        extraPricePerGibMonthKurus: 0,
      },
    });
    const bad = await hb(['disk', 'grow', '60']);
    expect(bad.code).not.toBe(0);
    expect(api.requests.some((req) => req.method === 'PUT')).toBe(false);
    const plan = await hb(['disk', 'grow', '100']);
    expect(plan.stderr).toContain('Planın bu disk boyutuna izin vermiyor');
    const shrink = await hb(['disk', 'grow', '20']);
    expect(shrink.stderr).toContain('küçültülemez');
  });
});

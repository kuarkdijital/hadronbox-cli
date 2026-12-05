import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatKurus } from '../src/commands/credits';
import { CREDIT, FakeApi, fakeMachine, type FakeApiOptions } from './fake-api';
import { TEST_KEY, runCli, type RunResult } from './helpers';

let dir: string;
let api: FakeApi;

async function startApi(options: FakeApiOptions = {}): Promise<void> {
  api = await new FakeApi(options).start();
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hb-credits-'));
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

const LEDGER = [
  {
    id: 'usage:2026-11-29',
    type: 'usage',
    amountKurus: -2500,
    balanceAfterKurus: 123450,
    createdAt: '2026-11-29T20:59:00.000Z',
    actor: 'system',
    source: null,
    packageCode: null,
    packageName: null,
    entryCount: 24,
    date: '2026-11-29',
  },
  {
    id: 'g1',
    type: 'grant',
    amountKurus: 100000,
    balanceAfterKurus: 125950,
    createdAt: '2026-11-28T10:00:00.000Z',
    actor: 'Hadronbox',
    source: 'beta',
    packageCode: null,
    packageName: null,
    entryCount: 1,
    date: null,
  },
];

describe('hb credits', () => {
  it('formats kuruş as tr-TR lira', () => {
    expect(formatKurus(123450)).toBe('1.234,50 TL');
    expect(formatKurus(5)).toBe('0,05 TL');
    expect(formatKurus(-250)).toBe('-2,50 TL');
  });

  it('shows balance, state, burn, estimate and expiring lots; hb balance is an alias', async () => {
    await startApi();
    const r = await hb(['credits']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('1.234,50 TL');
    expect(r.stdout).toContain('yeterli');
    expect(r.stdout).toContain('12,50 TL');
    expect(r.stdout).toContain('98 sa 46 dk');
    expect(r.stdout).toContain('KAYNAK');
    expect(r.stdout).toContain('500,00 TL');
    expect((await hb(['balance'])).stdout).toBe(r.stdout);
    expect(api.paths()[0]).toBe('GET /credits');
  });

  it('--json prints the API object as is; empty burn shows a dash', async () => {
    await startApi({
      credit: { ...CREDIT, state: 'exhausted', balanceKurus: 0, burnRateKurusPerHour: null, estimatedRemainingMinutes: null, expiringLots: [] },
    });
    const human = await hb(['credits']);
    expect(human.stdout).toContain('bitti');
    expect(human.stdout).not.toContain('KAYNAK');
    const json = JSON.parse((await hb(['credits', '--json'])).stdout) as Record<string, unknown>;
    expect(json).toMatchObject({ state: 'exhausted', balanceKurus: 0, burnRateKurusPerHour: null });
  });

  it('ledger lists rows, honours --limit and validates it locally', async () => {
    await startApi({ ledger: LEDGER });
    const r = await hb(['credits', 'ledger', '--limit', '1']);
    expect(r.code).toBe(0);
    expect(api.paths().at(-1)).toBe('GET /credits/ledger?limit=1');
    expect(r.stdout).toContain('2026-11-29');
    expect(r.stdout).toContain('-25,00 TL');
    expect(r.stdout).not.toContain('yükleme');
    const all = await hb(['credits', 'ledger']);
    expect(api.paths().at(-1)).toBe('GET /credits/ledger?limit=20');
    expect(all.stdout).toContain('+1.000,00 TL');
    const before = api.requests.length;
    for (const bad of ['0', '101', 'abc']) expect((await hb(['credits', 'ledger', `--limit=${bad}`])).code).toBe(2);
    expect(api.requests.length).toBe(before);
    expect(JSON.parse((await hb(['credits', 'ledger', '--json'])).stdout)).toMatchObject({ nextCursor: null });
  });

  it('an empty ledger says so', async () => {
    await startApi();
    expect((await hb(['credits', 'ledger'])).stdout).toContain('Henüz bakiye hareketi yok.');
  });

  it('402 CREDIT_INSUFFICIENT exits 5 with a pointer to the panel balance page', async () => {
    await startApi({ creditExhausted: true });
    const r = await hb(['create', 'web']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('https://hadronbox.tr/panel/bakiye');
    expect(r.stderr).toContain('kod: CREDIT_INSUFFICIENT');
  });
});

describe('hb credits budget / --machine (F7)', () => {
  it('ls: empty state, then set creates an organization budget (TL → kuruş, defaults), set again patches', async () => {
    await startApi();
    const empty = await hb(['credits', 'budget']);
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain('Henüz bütçe yok');
    const created = await hb(['credits', 'budget', 'set', '--limit', '1.250,50']);
    expect(created.code, created.stderr).toBe(0);
    expect(api.requests.at(-1)).toMatchObject({ method: 'POST', url: '/credits/budgets', body: { limitKurus: 125050 } });
    expect(created.stdout).toContain('Bütçe eklendi (organizasyon): 1.250,50 TL / ay, uyarı %80, sınırda: duraklat');
    const patched = await hb(['credits', 'budget', 'set', '--action', 'warn', '--warn', '90']);
    expect(api.requests.at(-1)).toMatchObject({ method: 'PATCH', url: '/credits/budgets/bdg_1', body: { action: 'warn', warnPercent: 90 } });
    expect(patched.stdout).toContain('güncellendi');
    api.budgetSpentKurus = 113_000;
    const list = await hb(['credits', 'budget', 'ls', '--lang', 'en']);
    expect(list.stdout).toContain('organization');
    expect(list.stdout).toContain('90%');
    expect(list.stdout).toContain('warn only');
    expect(list.stdout).toContain('at warning');
    expect(JSON.parse((await hb(['credits', 'budget', 'ls', '--json'])).stdout)).toMatchObject({ items: [{ id: 'bdg_1' }] });
  });

  it('set --machine targets the machine; validation is local; rm asks for --yes when not interactive', async () => {
    await startApi();
    api.machines.push(fakeMachine({ name: 'web' }));
    const id = api.machines[0]?.sandboxId as string;
    const before = api.requests.length;
    for (const bad of [['--limit', '0'], ['--limit', 'abc'], ['--limit', '10', '--warn', '100'], ['--limit', '10', '--action', 'stop']]) {
      expect((await hb(['credits', 'budget', 'set', ...bad])).code).toBe(2);
    }
    expect(api.requests.length).toBe(before);
    expect((await hb(['credits', 'budget', 'set', '--machine', 'web'])).code).toBe(2); // a new budget needs --limit
    const r = await hb(['credits', 'budget', 'set', '--machine', 'web', '--limit', '50']);
    expect(r.code, r.stderr).toBe(0);
    expect(api.requests.at(-1)).toMatchObject({ method: 'POST', body: { sandboxId: id, limitKurus: 5000 } });
    expect((await hb(['credits', 'budget', 'rm', '--machine', 'web'])).code).toBe(2);
    const removed = await hb(['credits', 'budget', 'rm', '--machine', 'web', '--yes']);
    expect(removed.code, removed.stderr).toBe(0);
    expect(api.requests.at(-1)).toMatchObject({ method: 'DELETE', url: '/credits/budgets/bdg_1' });
    const none = await hb(['credits', 'budget', 'rm', '--yes']);
    expect(none.code).toBe(4);
    expect(none.stderr).toContain('Bu hedef için bütçe yok');
  });

  it('--machine shows spend, hourly rate, current run and the machine budget', async () => {
    await startApi();
    api.machines.push(fakeMachine({ name: 'web' }));
    api.budgetSpentKurus = 1234;
    await hb(['credits', 'budget', 'set', '--machine', 'web', '--limit', '20']);
    const r = await hb(['credits', '--machine', 'web']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('12,34 TL');
    expect(r.stdout).toContain('4,80 TL');
    expect(r.stdout).toContain('yaklaşık 6,00 TL · 1 sa 15 dk');
    expect(r.stdout).toContain('12,34 TL / 20,00 TL (%61, duraklat)');
    expect(api.paths().at(-1)).toMatch(/^GET \/sandboxes\/.+\/usage$/);
  });

  it('402 BUDGET_EXCEEDED exits 5 and says how to continue', async () => {
    await startApi({ budgetExceeded: true });
    const r = await hb(['create', 'web']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('hb credits budget set');
    expect(r.stderr).toContain('kod: BUDGET_EXCEEDED');
  });
});

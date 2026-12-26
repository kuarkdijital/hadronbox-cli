import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Prompter } from '../src/prompt';
import { FakeApi, fakeDisk, type FakeApiOptions } from './fake-api';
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

function prompter(answer: string): Prompter & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async confirm(question) {
      asked.push(question);
      return false;
    },
    async secret(question) {
      asked.push(question);
      return '';
    },
    async text(question) {
      asked.push(question);
      return answer;
    },
  };
}

function hbTty(argv: string[], answer: string): Promise<RunResult & { asked: string[] }> {
  const ask = prompter(answer);
  return runCli(
    argv,
    {
      env: {
        HADRONBOX_CONFIG_DIR: dir,
        HADRONBOX_API_URL: api.url,
        HADRONBOX_CREDENTIAL_STORE: 'file',
        HADRONBOX_API_KEY: TEST_KEY,
      },
      prompter: ask,
    },
    { tty: true },
  ).then((r) => ({ ...r, asked: ask.asked }));
}

const deletes = () => api.requests.filter((r) => r.method === 'DELETE');

describe('hb disk (named disks, 0.8.0)', () => {
  it('bare "hb disk" lists the disks when features.disks is on, the legacy view otherwise', async () => {
    await startApi({ disksFeature: true });
    api.disks.push(fakeDisk({ name: 'ana-disk' }));
    const on = await hb(['disk']);
    expect(on.code).toBe(0);
    expect(on.stdout).toMatch(/^AD\s+BOYUT\s+DURUM\s+MAKİNE\s+AYLIK$/m);
    expect(api.paths()).toEqual(['GET /me', 'GET /disks?page=1&limit=100']);
    await api.stop();
    await startApi();
    const off = await hb(['disk']);
    expect(off.stdout).toContain('20 GB, 50 GB, 100 GB');
    expect(api.paths()).toEqual(['GET /me', 'GET /workspace']);
    await api.stop();
    // A key with machines:read but not account:read gets 403 on /me: the legacy view still answers (0.7.0 behaviour).
    await startApi({ meError: { status: 403, code: 'INSUFFICIENT_SCOPE' } });
    const scoped = await hb(['disk']);
    expect(scoped.code).toBe(0);
    expect(scoped.stdout).toContain('20 GB, 50 GB, 100 GB');
    expect(api.paths()).toEqual(['GET /me', 'GET /workspace']);
    await api.stop();
    // A CI key with account:read + machines:read but no disks:read: /me works, /disks is 403 → the legacy view.
    await startApi({ disksFeature: true, disksScopeMissing: true });
    const ci = await hb(['disk']);
    expect(ci.code).toBe(0);
    expect(ci.stdout).toContain('20 GB, 50 GB, 100 GB');
    expect(api.paths()).toEqual(['GET /me', 'GET /disks?page=1&limit=100', 'GET /workspace']);
  });

  it('ls: size with a pending grow, state, attached machine, monthly estimate and the limit line; --json keeps limits / pricing', async () => {
    await startApi();
    api.disks.push(
      fakeDisk({ name: 'ana-disk' }),
      fakeDisk({
        name: 'proje-a',
        sizeGib: 50,
        pendingSizeGib: 100,
        state: 'attached',
        attachedMachine: { id: 'sbx_x', name: 'web' },
        monthlyEstimateKurus: 7500,
      }),
    );
    const r = await hb(['disk', 'ls']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^ana-disk\s+20 GB\s+boşta\s+-\s+ücretsiz$/m);
    expect(r.stdout).toMatch(/^proje-a\s+50 GB → 100 GB\s+takılı\s+web\s+ayda 75,00 TL$/m);
    expect(r.stdout).toContain('Sınır: 2/3 disk · 120/150 GB');
    expect(r.stdout).not.toContain('SAHİP');
    const en = await hb(['disk', 'ls', '--lang', 'en']);
    expect(en.stdout).toMatch(/^NAME\s+SIZE\s+STATE\s+MACHINE\s+MONTHLY$/m);
    expect(en.stdout).toMatch(/^proje-a\s+50 GB → 100 GB\s+attached\s+web\s+75,00 TL a month$/m);
    const json = JSON.parse((await hb(['disk', 'ls', '--json'])).stdout) as Record<string, unknown>;
    expect(json).toMatchObject({
      disks: [{ name: 'ana-disk' }, { name: 'proje-a', pendingSizeGib: 100 }],
      limits: { maxDisks: 3, usedDisks: 2 },
      pricing: { includedGib: 20 },
    });
  });

  it('ls: an owner column once disks of more than one member are listed; an empty list explains how to create one', async () => {
    await startApi();
    const empty = await hb(['disk', 'ls']);
    expect(empty.stdout).toContain('Henüz disk yok');
    api.disks.push(
      fakeDisk({ name: 'benim' }),
      fakeDisk({ name: 'onun', owner: { id: 'usr_2', name: 'Ayşe' }, ownerLeft: true }),
    );
    const r = await hb(['disk', 'ls']);
    expect(r.stdout).toMatch(/AYLIK\s+SAHİP$/m);
    expect(r.stdout).toMatch(/^onun\s+.*Ayşe \(ayrıldı\)$/m);
  });

  it('show resolves a name through GET /disks/<name>; an unknown disk is DISK_NOT_FOUND (exit 4)', async () => {
    await startApi();
    api.disks.push(fakeDisk({ name: 'proje-a', lastBackupAt: '2026-12-25T03:00:00.000Z' }));
    const r = await hb(['disk', 'show', 'proje-a']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^Ad:\s+proje-a$/m);
    expect(r.stdout).toMatch(/^Durum:\s+boşta$/m);
    expect(r.stdout).toMatch(/^Aylık tahmin:\s+ücretsiz$/m);
    expect(api.paths()).toContain('GET /disks/proje-a');
    const json = JSON.parse((await hb(['disk', 'show', api.disks[0]!.id, '--json'])).stdout) as Record<string, unknown>;
    expect(json).toMatchObject({ name: 'proje-a', state: 'idle' });
    const missing = await hb(['disk', 'show', 'yok']);
    expect(missing.code).toBe(4);
    expect(missing.stderr).toContain('Bu disk bulunamadı. Disklerini gör: hb disk ls');
    expect(missing.stderr).toContain('kod: DISK_NOT_FOUND');
  });

  it('create sends { name, sizeGib } (default 20); bad names are refused locally; name taken / limit map to friendly errors', async () => {
    await startApi({ maxDisks: 2 });
    const r = await hb(['disk', 'create', 'proje-a']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Disk oluşturuldu: proje-a (20 GB)');
    expect(r.stderr).toContain('hb create <makine> --disk proje-a');
    expect(api.requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/disks',
      body: { name: 'proje-a', sizeGib: 20 },
    });
    const big = await hb(['disk', 'create', 'veri', '--size', '50', '--json']);
    expect(JSON.parse(big.stdout)).toMatchObject({ name: 'veri', sizeGib: 50 });
    const before = api.requests.length;
    const bad = await hb(['disk', 'create', 'Proje_A']);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('kod: INVALID_DISK_NAME');
    const badSize = await hb(['disk', 'create', 'x1', '--size', '30']);
    expect(badSize.code).toBe(2);
    expect(api.requests.length).toBe(before);
    const taken = await hb(['disk', 'create', 'proje-a']);
    expect(taken.code).toBe(6);
    expect(taken.stderr).toContain('kod: DISK_NAME_TAKEN');
    const full = await hb(['disk', 'create', 'ucuncu']);
    expect(full.code).toBe(5);
    expect(full.stderr).toContain('Disk sınırına ulaştın');
    expect(full.stderr).toContain('kod: PLAN_LIMIT_DISKS');
  });

  it('grow <disk> <size> sends PUT /disks/<disk>/size: an idle disk grows at once, an attached one is pending', async () => {
    await startApi();
    api.disks.push(
      fakeDisk({ name: 'proje-a' }),
      fakeDisk({ name: 'proje-b', state: 'attached', attachedMachine: { id: 'sbx_x', name: 'web' } }),
    );
    const now = await hb(['disk', 'grow', 'proje-a', '50']);
    expect(now.code).toBe(0);
    expect(now.stdout).toContain('Disk boyutu: proje-a 50 GB');
    expect(api.requests.at(-1)).toMatchObject({ method: 'PUT', url: '/disks/proje-a/size', body: { sizeGib: 50 } });
    const later = await hb(['disk', 'grow', 'proje-b', '100']);
    expect(later.stdout).toContain('Disk büyütülecek: proje-b 20 GB → 100 GB');
    const bad = await hb(['disk', 'grow', 'proje-a', '70']);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('kod: INVALID_OPTION_VALUE');
  });

  it('old "grow <size>" keeps PUT /workspace/size; with named disks on it adds a deprecation note', async () => {
    await startApi({ disksFeature: true });
    const r = await hb(['disk', 'grow', '50']);
    expect(r.code).toBe(0);
    expect(api.paths()).toEqual(['GET /me', 'PUT /workspace/size']);
    expect(r.stdout).toContain('50 GB (bir sonraki soğuk açılışta uygulanır)');
    expect(r.stderr).toContain('kullanımdan kalkıyor');
    expect(r.stderr).toContain('hb disk grow <disk> 50');
    await api.stop();
    await startApi();
    const off = await hb(['disk', 'grow', '50']);
    expect(off.code).toBe(0);
    expect(off.stderr).not.toContain('kullanımdan kalkıyor');
  });

  it('rename sends PATCH { name }; the new name is checked locally', async () => {
    await startApi();
    api.disks.push(fakeDisk({ name: 'proje-a' }), fakeDisk({ name: 'proje-c' }));
    const r = await hb(['disk', 'rename', 'proje-a', 'proje-b']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Disk yeniden adlandırıldı: proje-b');
    expect(api.requests.at(-1)).toMatchObject({ method: 'PATCH', url: '/disks/proje-a', body: { name: 'proje-b' } });
    const bad = await hb(['disk', 'rename', 'proje-b', '-x']);
    expect(bad.code).toBe(2);
    const missing = await hb(['disk', 'rename', 'proje-b']);
    expect(missing.stderr).toContain('kod: MISSING_ARGUMENT');
    const taken = await hb(['disk', 'rename', 'proje-b', 'proje-c']);
    expect(taken.stderr).toContain('kod: DISK_NAME_TAKEN');
  });

  it('rm without a terminal needs --yes or --confirm; --yes sends the disk name as confirmName', async () => {
    await startApi();
    api.disks.push(fakeDisk({ name: 'proje-a' }));
    const refused = await hb(['disk', 'rm', 'proje-a']);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('kod: CONFIRMATION_REQUIRED');
    expect(deletes()).toHaveLength(0);
    const r = await hb(['disk', 'rm', 'proje-a', '--yes']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Disk silindi: proje-a');
    expect(r.stderr).toContain('1 snapshot bu diskin kopyasını içeriyor');
    expect(r.stderr).toContain('Yedekler 14 gün tutulur');
    // DELETE goes to the id GET /disks/<name> returned, so a rename in between cannot redirect it.
    expect(deletes()[0]?.url).toMatch(/^\/disks\/vol_[0-9a-f-]{36}$/);
    expect(deletes()[0]?.body).toEqual({ confirmName: 'proje-a' });
    expect(api.disks).toHaveLength(0);
  });

  it('rm --confirm passes the given name; a wrong one is DISK_CONFIRM_MISMATCH (exit 2) and nothing is deleted', async () => {
    await startApi();
    api.disks.push(fakeDisk({ name: 'proje-a' }));
    const wrong = await hb(['disk', 'rm', 'proje-a', '--confirm', 'proje-b']);
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toContain('Onay için diskin adını tam olarak yaz.');
    expect(wrong.stderr).toContain('kod: DISK_CONFIRM_MISMATCH');
    expect(deletes()[0]).toMatchObject({ body: { confirmName: 'proje-b' } });
    expect(api.disks).toHaveLength(1);
    const ok = await hb(['disk', 'rm', 'proje-a', '--confirm', 'proje-a', '--json']);
    expect(JSON.parse(ok.stdout)).toMatchObject({ name: 'proje-a', hostCleanup: 'pending', backupRetentionDays: 14 });
  });

  it('rm on a terminal asks for the typed name: match deletes, mismatch refuses locally, empty cancels', async () => {
    await startApi();
    api.disks.push(fakeDisk({ name: 'proje-a' }));
    const cancelled = await hbTty(['disk', 'rm', 'proje-a'], '');
    expect(cancelled.code).toBe(0);
    expect(cancelled.stderr).toContain('Silme iptal edildi.');
    expect(cancelled.asked[0]).toContain('Onaylamak için diskin adını yaz (proje-a)');
    const wrong = await hbTty(['disk', 'rm', 'proje-a'], 'proje');
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toContain('kod: DISK_CONFIRM_MISMATCH');
    expect(deletes()).toHaveLength(0);
    const ok = await hbTty(['disk', 'rm', 'proje-a'], 'proje-a\n');
    expect(ok.code).toBe(0);
    expect(deletes()[0]).toMatchObject({ body: { confirmName: 'proje-a' } });
  });

  it('a legacy disk name with control characters never reaches the terminal (rm prompt, show, ls)', async () => {
    await startApi();
    const evil = fakeDisk({ name: 'eski\u001b]52;c;cGF5bG9hZA==\u0007\u001b[2Jdisk' });
    api.disks.push(evil);
    const id = evil.id as string;
    const shown = await hb(['disk', 'show', id]);
    const listed = await hb(['disk', 'ls']);
    const asked = await hbTty(['disk', 'rm', id], '');
    for (const text of [shown.stdout, shown.stderr, listed.stdout, asked.stderr, ...asked.asked]) {
      expect(text).not.toMatch(/\u001b|\u0007/u);
    }
    expect(asked.asked[0]).toContain('eski');
    // --yes sends the exact stored name (the API compares it byte for byte); the typed printable name works too.
    const yes = await hb(['disk', 'rm', id, '--yes']);
    expect(yes.code).toBe(0);
    expect(deletes().at(-1)).toMatchObject({ body: { confirmName: evil.name } });
  });

  it('rm on a terminal: typing the printed form of a legacy name sends the exact stored name', async () => {
    await startApi();
    const legacy = fakeDisk({ name: 'eski\u0007disk' });
    api.disks.push(legacy);
    const ok = await hbTty(['disk', 'rm', legacy.id as string], 'eski disk\n');
    expect(ok.code).toBe(0);
    expect(deletes()[0]).toMatchObject({ body: { confirmName: 'eski\u0007disk' } });
  });

  it('rm of an attached disk names the machine (DISK_IN_USE, exit 6) before asking anything', async () => {
    await startApi();
    api.disks.push(fakeDisk({ name: 'proje-a', state: 'attached', attachedMachine: { id: 'sbx_x', name: 'web' } }));
    const r = await hbTty(['disk', 'rm', 'proje-a'], 'proje-a');
    expect(r.code).toBe(6);
    expect(r.stderr).toContain('"web" makinesine takılı');
    expect(r.stderr).toContain('kod: DISK_IN_USE');
    expect(r.asked).toHaveLength(0);
    expect(deletes()).toHaveLength(0);
  });

  it('DISKS_DISABLED: the new subcommands print a clear message in both languages (exit 4)', async () => {
    await startApi({ disksDisabled: true });
    const tr = await hb(['disk', 'ls']);
    expect(tr.code).toBe(4);
    expect(tr.stderr).toContain('Adlandırılmış diskler bu ortamda henüz açık değil');
    expect(tr.stderr).toContain('kod: DISKS_DISABLED');
    const en = await hb(['disk', 'create', 'proje-a', '--lang', 'en']);
    expect(en.stderr).toContain('Named disks are not available in this environment yet');
    const json = JSON.parse((await hb(['disk', 'show', 'x1', '--json'])).stdout) as { error: { code: string } };
    expect(json.error.code).toBe('DISKS_DISABLED');
  });
});

describe('hb create --disk / --new-disk', () => {
  const posts = () => api.requests.filter((r) => r.method === 'POST' && r.url === '/sandboxes');

  it('--disk passes the name as diskId (the API resolves it); the machine output names its disk', async () => {
    await startApi({ disksFeature: true });
    api.disks.push(fakeDisk({ name: 'proje-a' }));
    const r = await hb(['create', 'web', '--disk', 'proje-a']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('web');
    expect(posts()[0]?.body).toMatchObject({ name: 'web', diskId: 'proje-a' });
    expect(posts()[0]?.body).not.toHaveProperty('newDisk');
    expect(r.stderr).toContain('Disk: proje-a (20 GiB, /workspace)');
    expect(r.stderr).not.toContain('geçici disk');
    const status = await hb(['status', 'web']);
    expect(status.stdout).toMatch(/kalıcı disk proje-a 20 GiB$/m);
    const inUse = await hb(['create', 'web2', '--disk', 'proje-a']);
    expect(inUse.code).toBe(6);
    expect(inUse.stderr).toContain('kod: DISK_IN_USE');
  });

  it('--new-disk <name> [--disk-size n] sends newDisk { name, sizeGib } (default 20)', async () => {
    await startApi({ disksFeature: true });
    await hb(['create', 'web', '--new-disk', 'proje-b', '--disk-size', '50']);
    expect(posts()[0]?.body).toMatchObject({ newDisk: { name: 'proje-b', sizeGib: 50 } });
    expect(posts()[0]?.body).not.toHaveProperty('diskId');
    await hb(['create', 'api', '--new-disk', 'proje-c']);
    expect(posts()[1]?.body).toMatchObject({ newDisk: { name: 'proje-c', sizeGib: 20 } });
    expect(api.disks.map((d) => d.name)).toEqual(['proje-b', 'proje-c']);
  });

  it('the disk options are checked before any request: both, --disk-size alone, with a snapshot, a bad name, a bad size', async () => {
    await startApi();
    const cases: Array<[string[], string]> = [
      [['create', 'web', '--disk', 'a1', '--new-disk', 'b1'], 'CONFLICTING_OPTIONS'],
      [['create', 'web', '--disk-size', '50'], 'MISSING_ARGUMENT'],
      [['create', 'web', '--disk', 'a1', '--from-snapshot', 'snp_x'], 'CONFLICTING_OPTIONS'],
      [['create', 'web', '--new-disk', 'Bad_Name'], 'INVALID_DISK_NAME'],
      [['create', 'web', '--disk', '../x'], 'INVALID_DISK_NAME'],
      [['create', 'web', '--new-disk', 'b1', '--disk-size', '30'], 'INVALID_OPTION_VALUE'],
    ];
    for (const [argv, code] of cases) {
      const r = await hb(argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.stderr, argv.join(' ')).toContain(`kod: ${code}`);
    }
    const both = await hb(['create', 'web', '--disk', 'a1', '--new-disk', 'b1']);
    expect(both.stderr).toContain('--disk ve --new-disk birlikte kullanılamaz.');
    expect(api.requests).toHaveLength(0);
  });

  it('EPHEMERAL_WORKSPACE: a warning line on stderr; with --json stdout stays one document carrying meta.warnings', async () => {
    await startApi({ disksFeature: true });
    const r = await hb(['create', 'web']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('web');
    expect(r.stderr).toContain('uyarı: geçici disk: makine silinince /workspace’teki veri gider');
    const json = await hb(['create', 'api', '--json']);
    expect(json.code).toBe(0);
    const doc = JSON.parse(json.stdout) as Record<string, unknown>;
    expect(doc).toMatchObject({ name: 'api', workspace: 'ephemeral', meta: { warnings: ['EPHEMERAL_WORKSPACE'] } });
    expect(json.stderr).toContain('geçici disk');
    const en = await hb(['create', 'db', '--lang', 'en']);
    expect(en.stderr).toContain('warning: temporary disk');
  });

  it('no warning and no meta key while named disks are off; DISKS_DISABLED for a disk option', async () => {
    await startApi();
    const r = await hb(['create', 'web', '--json']);
    expect(r.stderr).not.toContain('geçici disk');
    expect(JSON.parse(r.stdout)).not.toHaveProperty('meta');
    await api.stop();
    await startApi({ disksDisabled: true });
    const off = await hb(['create', 'web', '--disk', 'proje-a']);
    expect(off.code).toBe(2);
    expect(off.stderr).toContain('kod: DISKS_DISABLED');
  });
});

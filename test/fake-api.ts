import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { TEST_KEY } from './helpers';

/**
 * In-process fake of the panel API on 127.0.0.1 (real HTTP, real fetch) with the routes the CLI commands use. Shapes follow
 * the panel API: envelope `{ data, meta }`, list `{ data, pagination, quota, meta }`, errors `{ statusCode, error, code,
 * message }`, lifecycle routes are POST (pause/resume/stop/destroy) and answer 201.
 */
export interface FakeMachine {
  sandboxId: string;
  name: string;
  status: 'creating' | 'running' | 'paused' | 'stopped' | 'error';
  size: 'small' | 'medium' | 'large' | null;
  vcpuCount: number | null;
  memoryMib: number | null;
  diskMib: number | null;
  autoPause: boolean;
  idleTimeoutMinutes: number | null;
  pausedReason: 'user' | 'idle' | 'max_runtime' | null;
  statusReason: string | null;
  createdAt: string;
  lastActiveAt: string | null;
  runningSince: string | null;
  templateCode: string | null;
  sourceSnapshotId: string | null;
  /** Attached persistent /workspace volume (MiB); absent / null = ephemeral. */
  workspaceSizeMib?: number | null;
  workspaceRequestedSizeMib?: number | null;
  /** Named disk on the machine (ADR-diskler §3); default `ana-disk` when workspaceSizeMib is set. */
  diskId?: string;
  diskName?: string;
}

/** `/v1/disks` row (ADR-diskler §12); checked against the server's DiskView in a private contract check. */
export interface FakeDisk {
  id: string;
  name: string;
  sizeGib: number;
  sizeMib: number;
  pendingSizeGib: number | null;
  state: 'idle' | 'attached' | 'moving' | 'lost';
  attachedMachine: { id: string; name: string } | null;
  owner: { id: string; name: string } | null;
  ownerLeft: boolean;
  createdAt: string;
  lastBackupAt: string | null;
  monthlyEstimateKurus: number;
}

let diskCounter = 0;
export function fakeDisk(overrides: Partial<FakeDisk> = {}): FakeDisk {
  diskCounter += 1;
  const sizeGib = overrides.sizeGib ?? 20;
  return {
    id: `vol_00000000-0000-4000-8000-${String(diskCounter).padStart(12, '0')}`,
    name: 'ana-disk',
    sizeGib,
    sizeMib: sizeGib * 1024,
    pendingSizeGib: null,
    state: 'idle',
    attachedMachine: null,
    owner: { id: 'usr_1', name: 'Sen' },
    ownerLeft: false,
    createdAt: '2026-12-20T10:00:00.000Z',
    lastBackupAt: null,
    monthlyEstimateKurus: 0,
    ...overrides,
  };
}

export interface FakeSnapshot {
  snapshotId: string;
  name: string;
  ref: string;
  status: 'pending' | 'creating' | 'ready' | 'failed';
  statusReason: string | null;
  sourceMachine: { sandboxId: string; name: string };
  templateCode: string | null;
  imageKind: 'terminal' | 'desktop';
  sizeBytes: string | null;
  createdAt: string;
  readyAt: string | null;
}

let snapshotCounter = 0;
export function fakeSnapshot(overrides: Partial<FakeSnapshot> = {}): FakeSnapshot {
  snapshotCounter += 1;
  const name = overrides.name ?? 'web-ilk';
  return {
    snapshotId: `snp_00000000-0000-4000-8000-${String(snapshotCounter).padStart(12, '0')}`,
    name,
    ref: `s:${name}`,
    status: 'ready',
    statusReason: null,
    sourceMachine: { sandboxId: 'sbx_00000000-0000-4000-8000-0000000000aa', name: 'web' },
    templateCode: 'standard',
    imageKind: 'terminal',
    sizeBytes: '1073741824',
    createdAt: '2026-11-29T10:00:00.000Z',
    readyAt: '2026-11-29T10:02:00.000Z',
    ...overrides,
  };
}

export interface RecordedRequest {
  method: string;
  url: string;
  authorization: string | undefined;
  userAgent: string | undefined;
  body: unknown;
}

export interface FakeApiOptions {
  validKeys?: string[];
  /** Max page size the fake honours (to exercise CLI paging). */
  pageCap?: number;
  quotaLimit?: number;
  /** Respond to GET /me with this error instead (status, code). */
  meError?: { status: number; code: string };
  /** Reject creates with 402 PLAN_LIMIT_MACHINES. */
  quotaFull?: boolean;
  /** Plan size limits; a create whose preset is above them → 402 PLAN_LIMIT_SIZE with details. */
  sizeLimits?: { maxVcpu: number; maxMemoryMib: number };
  /** Reject the first N creates of generated names (hb-…) with NAME_TAKEN. */
  takenGeneratedNames?: number;
  /** Reject creates with the uniform 402 limit body (details { resource, limit, used, ... }). */
  quotaFullDetailed?: { paymentsEnabled: boolean };
  /** The plan allows auto-pause off (else 403 AUTO_PAUSE_REQUIRED); idle bounds 5..15 like the free beta. */
  autoPauseOptional?: boolean;
  /** Credit balance overview served at GET /credits (default: a healthy balance). */
  credit?: Record<string, unknown>;
  /** Ledger rows served at GET /credits/ledger (newest first; `limit` is honoured). */
  ledger?: Array<Record<string, unknown>>;
  /** Reject creates with 402 CREDIT_INSUFFICIENT. */
  creditExhausted?: boolean;
  /** Reject creates with 402 BUDGET_EXCEEDED. */
  budgetExceeded?: boolean;
  /** Snapshots taken with POST /snapshots go pending → creating → ready (or failed) over the next GET /snapshots calls. */
  snapshotEnds?: 'ready' | 'failed';
  /** Reject POST /snapshots with 402 PLAN_LIMIT_SNAPSHOTS. */
  snapshotLimitFull?: boolean;
  /** GET /workspace body (the persistent disk); PUT /workspace/size records a grow on it. */
  workspace?: Record<string, unknown>;
  /** How a run started with POST /agent-runs ends (it advances one status per GET /agent-runs/:id). Default succeeded. */
  runEnds?: 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
  /** Reject POST /agent-runs with 409 AGENT_RUN_LIMIT. */
  runLimitFull?: boolean;
  /** GET /agent-runs/:id/output answers 409 INVALID_STATE (the command is on another server). */
  runOutputUnavailable?: boolean;
  /** Every agent run route answers 404 AGENT_RUNS_DISABLED. */
  runsDisabled?: boolean;
  /** How many machines still fit (fan-out and agent comparisons); default: the machine quota minus machines. */
  capacityLeft?: number;
  /** GET /me `features.disks` (DISKS_ENABLED=on); also makes a machine create without a disk answer EPHEMERAL_WORKSPACE. */
  disksFeature?: boolean;
  /** Every /disks route and a machine create with a disk answer 404 / 400 DISKS_DISABLED (DISKS_ENABLED=off). */
  disksDisabled?: boolean;
  /** Every /disks route answers 403 INSUFFICIENT_SCOPE (a key without disks:read / disks:write). */
  disksScopeMissing?: boolean;
  /** Plan limit of live disks (POST /disks, newDisk → 402 PLAN_LIMIT_DISKS above it); default 3. */
  maxDisks?: number;
}

/** Agent comparison (POST/GET /agent-run-groups). */
export interface FakeGroup {
  id: string;
  name: string | null;
  repoUrl: string;
  branch: string | null;
  task: string;
  status: string;
  totalCostKurus: number | null;
  runs: Array<Record<string, unknown>>;
  createdAt: string;
}

export interface FakeRun {
  id: string;
  status: string;
  agent: string;
  repoUrl: string;
  branch: string | null;
  task: string;
  size: string;
  timeoutMinutes: number;
  destroyOnFinish: boolean;
  secrets: string[];
  machineId: string | null;
  failureReason: string | null;
  exitCode: number | null;
  changedFiles: number | null;
  diffStat: string | null;
  outputTail: string | null;
  cancelRequested: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

let runCounter = 0;
export function fakeRun(overrides: Partial<FakeRun> = {}): FakeRun {
  runCounter += 1;
  return {
    id: `run_${String(runCounter).padStart(32, '0')}`,
    status: 'succeeded',
    agent: 'claude-code',
    repoUrl: 'https://github.com/acme/web',
    branch: null,
    task: 'Fix the failing test',
    size: 'small',
    timeoutMinutes: 30,
    destroyOnFinish: false,
    secrets: [],
    machineId: 'sbx_ar_000000000000000000000001',
    failureReason: null,
    exitCode: 0,
    changedFiles: 2,
    diffStat: ' a.ts | 2 +-\n b.ts | 1 +',
    outputTail: 'all done\n',
    cancelRequested: false,
    startedAt: '2026-12-06T10:31:44.000Z',
    finishedAt: '2026-12-06T10:42:07.000Z',
    createdAt: '2026-12-06T10:30:00.000Z',
    updatedAt: '2026-12-06T10:42:07.000Z',
    ...overrides,
  };
}

/** GET /credits body (kuruş); mirrors the server's CreditOverview. */
export const CREDIT = {
  balanceKurus: 123450,
  state: 'ok',
  cycleBaseKurus: 200000,
  usedPercent: 38.3,
  burnRateKurusPerHour: 1250,
  estimatedRemainingMinutes: 5926,
  expiringLots: [{ source: 'beta', remainingKurus: 50000, amountKurus: 100000, expiresAt: '2026-12-10T00:00:00.000Z' }],
  enforced: true,
};

let counter = 0;
export function fakeId(): string {
  counter += 1;
  return `sbx_00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
}

export function fakeMachine(overrides: Partial<FakeMachine> = {}): FakeMachine {
  return {
    sandboxId: fakeId(),
    name: 'web',
    status: 'running',
    size: 'medium',
    vcpuCount: 2,
    memoryMib: 4096,
    diskMib: 20480,
    autoPause: true,
    idleTimeoutMinutes: 30,
    pausedReason: null,
    statusReason: null,
    createdAt: '2026-11-20T10:00:00.000Z',
    lastActiveAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    runningSince: '2026-11-20T10:00:05.000Z',
    templateCode: 'standard',
    sourceSnapshotId: null,
    ...overrides,
  };
}

/** GET/POST machine response; checked against the server's SandboxResponse type in a private contract check. */
export interface FakeMachineResponse extends FakeMachine {
  goldenImage: string;
  imageTag: string | null;
  imageKind: 'terminal';
  displayGeometry: string | null;
  organizationId: string;
  ownerUserId: string | null;
  updatedAt: string;
  deletedAt: string | null;
  source: { type: 'template'; ref: string; label: string };
  workspace: 'persistent' | 'ephemeral';
  workspaceSizeMib: number | null;
  workspaceRequestedSizeMib: number | null;
  /** ADR-diskler §3: the machine's disk; null = temporary disk. */
  disk: { id: string; name: string; sizeMib: number; requestedSizeMib: number | null } | null;
}

export interface FakeMachineDetailResponse extends FakeMachineResponse {
  envKeys: string[];
}

export function toResponse(m: FakeMachine): FakeMachineResponse {
  return {
    ...m,
    goldenImage: 'hadronbox/golden',
    imageTag: null,
    imageKind: 'terminal',
    displayGeometry: null,
    organizationId: 'org_1',
    ownerUserId: 'usr_1',
    updatedAt: m.createdAt,
    deletedAt: null,
    source: { type: 'template', ref: `t:${m.templateCode ?? 'standard'}`, label: m.templateCode ?? 'standard' },
    workspace: typeof m.workspaceSizeMib === 'number' ? 'persistent' : 'ephemeral',
    workspaceSizeMib: m.workspaceSizeMib ?? null,
    workspaceRequestedSizeMib: m.workspaceRequestedSizeMib ?? null,
    disk:
      typeof m.workspaceSizeMib === 'number'
        ? {
            id: m.diskId ?? `vol_00000000-0000-4000-8000-${m.name.padEnd(12, '0').slice(0, 12).replace(/[^0-9a-f]/g, '0')}`,
            name: m.diskName ?? 'ana-disk',
            sizeMib: m.workspaceSizeMib,
            requestedSizeMib: m.workspaceRequestedSizeMib ?? null,
          }
        : null,
  };
}

export function toDetailResponse(m: FakeMachine): FakeMachineDetailResponse {
  return { ...toResponse(m), envKeys: ['NODE_ENV'] };
}

/** GET /me fixture; checked against the server's MeResponse type in a private contract check. */
export const ME = {
  user: {
    id: 'usr_1',
    email: 'sen@ornek.com',
    name: 'Sen',
    emailVerified: true,
    createdAt: '2026-01-01T00:00:00Z',
    pendingEmail: null,
    pendingEmailExpiresAt: null,
    consent: {
      termsVersion: 'v1',
      kvkkNoticeVersion: 'v1',
      acceptedAt: '2026-01-01T00:00:00Z',
      required: false,
      changed: { terms: false, kvkkNotice: false },
      current: { termsVersion: 'v1', kvkkNoticeVersion: 'v1' },
    },
    notifyUsageEmails: true,
    locale: 'tr' as const,
  },
  organization: {
    id: 'org_1',
    name: 'Kişisel',
    slug: 'kisisel',
    isPersonal: true,
    deletionScheduledAt: null,
    deletionKind: null,
  },
  membership: { role: 'owner' as const },
  memberships: [{ organizationId: 'org_1', name: 'Kişisel', isPersonal: true, role: 'owner' as const }],
  plan: {
    code: 'free',
    name: 'Ücretsiz',
    tier: 'free' as const,
    package: null,
    source: 'free_default' as const,
    expiresAt: null,
    limits: {
      maxSandboxes: 2,
      maxVcpu: 2,
      maxMemoryMib: 4096,
      maxStorageMib: 10240,
      desktopAllowed: false,
      maxMembers: 1,
      maxSnapshots: 2,
      idleTimeoutMinutes: 30,
      maxRunMinutes: 480,
      premiumTemplates: false,
      maxExposedPorts: 2,
      publicPortsAllowed: false,
      maxTerminalSessions: 3,
      autoPauseOptional: false,
      maxServicesPerMachine: 1,
      maxWorkspaceVolumeMib: 20480,
      maxDisks: 1,
      maxDiskTotalMib: 20480,
    },
    machineSizes: [{ size: 'medium' as const, vcpu: 2, memoryGib: 4, diskGib: 20, allowed: true }],
  },
  betaInvites: { total: 0, used: 0, enabled: true },
  auth: { type: 'api_key' as const, apiKey: { id: 'key_1', name: 'dizüstü' } },
  // Always false for API keys (operator console visibility, sessions only).
  platformOperator: false,
  features: { agentRuns: true, disks: false },
  credit: null,
  // The CLI never blocks on it (API keys keep working, with a Warning header on writes).
  consentRequired: false,
};

/** GET /sandboxes envelope; checked against the server's PaginatedApiResponse type in a private contract check. */
export type FakeListResponse = {
  quota: { used: number; limit: number };
  data: FakeMachineResponse[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  meta: { timestamp: string };
};

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function error(
  res: ServerResponse,
  status: number,
  code: string,
  message = code,
  details?: Record<string, unknown>,
): void {
  send(res, status, { statusCode: status, error: 'Error', code, message, ...(details ? { details } : {}) });
}

/** Mirror of the API machine size presets (small/medium/large, 2026-12-05 shapes). */
const SIZE_PRESETS = {
  small: { vcpu: 2, memoryMib: 2048 },
  medium: { vcpu: 2, memoryMib: 4096 },
  large: { vcpu: 4, memoryMib: 8192 },
} as const;
/** Desktop templates of the fake catalogue (API: imageKind desktop needs at least medium). */
const DESKTOP_TEMPLATES = new Set(['omarchy']);
type FakeSize = keyof typeof SIZE_PRESETS;
const isFakeSize = (v: unknown): v is FakeSize => v === 'small' || v === 'medium' || v === 'large';

function data(res: ServerResponse, status: number, value: unknown, warnings: string[] = []): void {
  send(res, status, {
    data: value,
    meta: { timestamp: new Date().toISOString(), ...(warnings.length > 0 ? { warnings } : {}) },
  });
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of req) text += String(chunk);
  return text === '' ? undefined : (JSON.parse(text) as unknown);
}

export class FakeApi {
  /** GET /workspace body: the option, or a 20 GiB disk on a plan up to 100 GiB. */
  private workspace(): Record<string, unknown> {
    return (
      this.options.workspace ?? {
        exists: true,
        sizeGib: 20,
        pendingSizeGib: null,
        includedGib: 20,
        choices: [20, 50, 100],
        maxSizeGib: 100,
        growAvailable: true,
        unavailableReason: null,
        applies: 'next_start',
        extraPricePerGibMonthKurus: 0,
      }
    );
  }

  readonly requests: RecordedRequest[] = [];
  machines: FakeMachine[] = [];
  /** Spend budgets (GET/POST/PATCH/DELETE /credits/budgets); spend is `budgetSpentKurus`. */
  budgets: Array<Record<string, unknown>> = [];
  budgetSpentKurus = 0;
  snapshots: FakeSnapshot[] = [];
  /** Named disks (/disks). */
  disks: FakeDisk[] = [];
  /** Agent comparisons. */
  groups: FakeGroup[] = [];
  /** Agent runs (POST/GET /agent-runs ...); runs created through POST advance one status per GET /agent-runs/:id. */
  runs: FakeRun[] = [];
  /** Ids of runs that move on with each GET /agent-runs/:id (all runs started with POST; tests may add their own). */
  readonly advancing = new Set<string>();
  /** Runs whose live output was read; a running run ends on the GET after that (at once with runOutputUnavailable). */
  private readonly streamed = new Set<string>();
  private readonly runningPolls = new Map<string, number>();
  /** Snapshots taken through POST /snapshots; only these advance on list calls. */
  private readonly inFlight = new Set<string>();
  private server: Server | undefined;
  private generatedRejected = 0;
  url = '';

  constructor(private readonly options: FakeApiOptions = {}) {}

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e: unknown) => error(res, 500, 'FAKE_FAILURE', String(e)));
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    const address = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  paths(): string[] {
    return this.requests.map((r) => `${r.method} ${r.url}`);
  }

  private handleSnapshots(
    method: string,
    segments: string[],
    url: URL,
    body: unknown,
    res: ServerResponse,
  ): void {
    if (segments.length === 1 && method === 'GET') {
      // Snapshots still in flight advance one step per list call.
      for (const s of this.snapshots.filter((x) => this.inFlight.has(x.snapshotId))) {
        if (s.status === 'pending') s.status = 'creating';
        else if (s.status === 'creating') {
          s.status = this.options.snapshotEnds ?? 'ready';
          s.statusReason = s.status === 'failed' ? 'driver_error' : null;
        }
      }
      const search = url.searchParams.get('search');
      const filtered = this.snapshots.filter((s) => !search || s.name.toLowerCase().includes(search.toLowerCase()));
      const page = Number(url.searchParams.get('page') ?? '1');
      const limit = Math.min(Number(url.searchParams.get('limit') ?? '20'), this.options.pageCap ?? 100);
      return send(res, 200, {
        data: filtered.slice((page - 1) * limit, page * limit),
        pagination: { page, limit, total: filtered.length, totalPages: Math.ceil(filtered.length / limit) },
        meta: { timestamp: 'x' },
      });
    }
    if (segments.length === 1 && method === 'POST') {
      const input = body as Record<string, unknown>;
      if (this.options.snapshotLimitFull) return error(res, 402, 'PLAN_LIMIT_SNAPSHOTS', 'server text');
      const machine = this.machines.find((m) => m.sandboxId === input.sandboxId);
      if (!machine) return error(res, 404, 'SANDBOX_NOT_FOUND', 'Machine not found');
      if (this.snapshots.some((s) => s.name === input.name)) return error(res, 409, 'NAME_TAKEN');
      const snapshot = fakeSnapshot({
        name: String(input.name),
        status: 'pending',
        sizeBytes: null,
        readyAt: null,
        sourceMachine: { sandboxId: machine.sandboxId, name: machine.name },
      });
      this.snapshots.push(snapshot);
      this.inFlight.add(snapshot.snapshotId);
      return data(res, 202, snapshot);
    }
    if (segments.length === 3 && segments[2] === 'fanout' && method === 'POST') {
      return this.handleFanout(segments[1] as string, (body ?? {}) as Record<string, unknown>, res);
    }
    if (segments.length === 2 && method === 'DELETE') {
      const found = this.snapshots.find((s) => s.snapshotId === segments[1]);
      if (!found) return error(res, 404, 'SNAPSHOT_NOT_FOUND', 'Snapshot not found');
      this.snapshots = this.snapshots.filter((s) => s !== found);
      res.writeHead(204);
      res.end();
      return;
    }
    return error(res, 404, 'NOT_FOUND');
  }


  private findDisk(ref: string | undefined): FakeDisk | undefined {
    return this.disks.find((d) => d.id === ref || d.name === ref);
  }

  private diskLimitError(res: ServerResponse): boolean {
    const limit = this.options.maxDisks ?? 3;
    if (this.disks.length < limit) return false;
    error(res, 402, 'PLAN_LIMIT_DISKS', 'server text', { limit, used: this.disks.length });
    return true;
  }

  private handleDisks(method: string, segments: string[], url: URL, body: unknown, res: ServerResponse): void {
    if (this.options.disksDisabled) return error(res, 404, 'DISKS_DISABLED', 'Disks are not enabled');
    if (this.options.disksScopeMissing) return error(res, 403, 'INSUFFICIENT_SCOPE', 'Insufficient scope');
    const input = (body ?? {}) as Record<string, unknown>;
    const validName = (name: unknown) => typeof name === 'string' && /^[a-z0-9][a-z0-9-]{1,39}$/.test(name);
    if (segments.length === 1 && method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? '1');
      const limit = Math.min(Number(url.searchParams.get('limit') ?? '20'), this.options.pageCap ?? 100);
      const total = this.disks.reduce((sum, d) => sum + (d.pendingSizeGib ?? d.sizeGib), 0);
      return send(res, 200, {
        data: this.disks.slice((page - 1) * limit, page * limit),
        pagination: { page, limit, total: this.disks.length, totalPages: Math.ceil(this.disks.length / limit) },
        limits: {
          maxDisks: this.options.maxDisks ?? 3,
          usedDisks: this.disks.length,
          maxTotalGib: 150,
          usedTotalGib: total,
          choices: [20, 50, 100],
          scope: 'organization',
        },
        pricing: { includedGib: 20, includedRemainingGib: 0, pricePerGibMonthKurus: 0, extraPricePerGibMonthKurus: 250 },
        meta: { timestamp: 'x' },
      });
    }
    if (segments.length === 1 && method === 'POST') {
      if (!validName(input['name'])) return error(res, 400, 'VALIDATION', 'name must match');
      if (![20, 50, 100].includes(input['sizeGib'] as number)) return error(res, 400, 'VALIDATION', 'sizeGib');
      if (this.findDisk(input['name'] as string)) {
        return error(res, 409, 'DISK_NAME_TAKEN', 'taken', { name: input['name'] as string });
      }
      if (this.diskLimitError(res)) return;
      const disk = fakeDisk({ name: input['name'] as string, sizeGib: input['sizeGib'] as number });
      this.disks.push(disk);
      return data(res, 201, disk);
    }
    const disk = this.findDisk(segments[1]);
    if (!disk) return error(res, 404, 'DISK_NOT_FOUND', 'Disk not found');
    if (segments.length === 2 && method === 'GET') return data(res, 200, disk);
    if (segments.length === 2 && method === 'PATCH') {
      if (!validName(input['name'])) return error(res, 400, 'VALIDATION', 'name must match');
      const other = this.findDisk(input['name'] as string);
      if (other && other !== disk) return error(res, 409, 'DISK_NAME_TAKEN', 'taken', { name: input['name'] as string });
      disk.name = input['name'] as string;
      return data(res, 200, disk);
    }
    if (segments.length === 3 && segments[2] === 'size' && method === 'PUT') {
      const sizeGib = input['sizeGib'];
      if (typeof sizeGib !== 'number' || ![20, 50, 100].includes(sizeGib)) return error(res, 400, 'VALIDATION', 'sizeGib');
      if (disk.owner?.id !== 'usr_1') return error(res, 403, 'DISK_NOT_OWNER', 'not yours');
      if (sizeGib < disk.sizeGib) return error(res, 409, 'WORKSPACE_SHRINK_REFUSED', 'no shrink');
      // A disk that is attached (placed) grows at its next cold boot; an idle one at once.
      if (disk.state === 'attached') disk.pendingSizeGib = sizeGib === disk.sizeGib ? null : sizeGib;
      else {
        disk.sizeGib = sizeGib;
        disk.sizeMib = sizeGib * 1024;
      }
      return data(res, 200, disk);
    }
    if (segments.length === 2 && method === 'DELETE') {
      const confirmName = input['confirmName'];
      if (typeof confirmName !== 'string' || confirmName === '') return error(res, 400, 'VALIDATION', 'confirmName');
      if (confirmName !== disk.name) return error(res, 400, 'DISK_CONFIRM_MISMATCH', 'mismatch');
      if (disk.attachedMachine) {
        return error(res, 409, 'DISK_IN_USE', 'attached', { sandboxId: disk.attachedMachine.id, name: disk.name });
      }
      this.disks = this.disks.filter((d) => d !== disk);
      return data(res, 202, {
        id: disk.id,
        name: disk.name,
        deletedAt: '2026-12-26T10:00:00.000Z',
        hostCleanup: 'pending',
        snapshotCopies: 1,
        backupRetentionDays: 14,
      });
    }
    return error(res, 404, 'NOT_FOUND');
  }

  private advanceRun(run: FakeRun): void {
    if (!this.advancing.has(run.id)) return;
    const order = ['queued', 'provisioning', 'running'];
    const at = order.indexOf(run.status);
    if (at !== -1 && at < order.length - 1) {
      run.status = order[at + 1] ?? run.status;
      if (run.status === 'running') run.startedAt = '2026-12-06T10:31:44.000Z';
      return;
    }
    if (run.status !== 'running') return;
    // A run nobody streams (--json) ends after a few polls, like a real one ending by itself.
    const polls = (this.runningPolls.get(run.id) ?? 0) + 1;
    this.runningPolls.set(run.id, polls);
    if (!this.options.runOutputUnavailable && !this.streamed.has(run.id) && polls < 3) return;
    const ends = this.options.runEnds ?? 'succeeded';
    run.status = ends;
    run.finishedAt = '2026-12-06T10:42:07.000Z';
    run.outputTail = 'all done\n';
    run.exitCode = ends === 'succeeded' ? 0 : ends === 'failed' ? 2 : null;
    run.changedFiles = ends === 'succeeded' ? 2 : null;
    run.diffStat = ends === 'succeeded' ? ' a.ts | 2 +-\n b.ts | 1 +' : null;
    run.failureReason = ends === 'failed' ? 'agent_failed' : null;
    this.advancing.delete(run.id);
  }

  /** Machines that still fit (fan-out and comparisons). */
  private capacity(): number {
    return this.options.capacityLeft ?? Math.max(0, (this.options.quotaLimit ?? 2) - this.machines.length);
  }

  /** Answers the whole-request refusal of a fan-out or a comparison; true when `requested` machines do not fit. */
  private capacityError(requested: number, res: ServerResponse): boolean {
    const remaining = this.capacity();
    if (this.options.creditExhausted) {
      error(res, 402, 'CREDIT_INSUFFICIENT', 'server text', { requested, remaining: 0, balanceKurus: 0 });
      return true;
    }
    if (requested > remaining) {
      const limit = this.options.quotaLimit ?? 2;
      error(res, 402, 'PLAN_LIMIT_MACHINES', 'server text', {
        resource: 'machines',
        limit,
        used: limit - remaining,
        planBased: true,
        paymentsEnabled: false,
        requested,
        remaining,
      });
      return true;
    }
    return false;
  }

  private handleFanout(snapshotId: string, input: Record<string, unknown>, res: ServerResponse): void {
    const source = this.snapshots.find((s) => s.snapshotId === snapshotId);
    if (!source) return error(res, 404, 'SNAPSHOT_NOT_FOUND', 'Snapshot not found');
    if (source.status !== 'ready') return error(res, 409, 'SNAPSHOT_NOT_READY');
    const count = Number(input['count']);
    if (!Number.isInteger(count) || count < 1 || count > 10) return error(res, 400, 'VALIDATION', 'bad count');
    const allOrNothing = input['allOrNothing'] !== false;
    const remaining = this.capacity();
    if (allOrNothing || remaining === 0) {
      if (this.capacityError(allOrNothing ? count : 1, res)) return;
    }
    const prefix = typeof input['namePrefix'] === 'string' ? input['namePrefix'] : source.name;
    const size: FakeSize = isFakeSize(input['size']) ? input['size'] : 'small';
    const created: FakeMachine[] = [];
    const failed: Array<{ index: number; name: string; code: string }> = [];
    for (let i = 1; i <= count; i += 1) {
      const name = `${prefix}-${i}`;
      if (created.length >= remaining) failed.push({ index: i, name, code: 'PLAN_LIMIT_MACHINES' });
      else if (this.machines.some((m) => m.name === name)) failed.push({ index: i, name, code: 'NAME_TAKEN' });
      else {
        const machine = fakeMachine({ name, status: 'creating', size, sourceSnapshotId: snapshotId, lastActiveAt: null });
        this.machines.push(machine);
        created.push(machine);
      }
    }
    return data(res, 201, {
      created: created.map(toResponse),
      failed,
      requested: count,
      estimate: { hourlyKurusEach: 480, hourlyKurusTotal: 480 * count },
    });
  }

  private handleGroups(method: string, segments: string[], body: unknown, res: ServerResponse): void {
    if (this.options.runsDisabled) return error(res, 404, 'AGENT_RUNS_DISABLED', 'off');
    if (segments.length === 1 && method === 'POST') {
      const input = (body ?? {}) as Record<string, unknown>;
      const agents = Array.isArray(input['agents']) ? (input['agents'] as string[]) : [];
      if (agents.length < 2 || agents.length > 4 || new Set(agents).size !== agents.length) {
        return error(res, 400, 'VALIDATION', 'agents');
      }
      if (this.capacityError(agents.length, res)) return;
      const repoUrl = String(input['repoUrl'] ?? '');
      const runs = agents.map((agent) =>
        fakeRun({
          status: 'running',
          agent,
          repoUrl,
          task: String(input['task'] ?? ''),
          exitCode: null,
          changedFiles: null,
          diffStat: null,
          finishedAt: null,
        }),
      );
      const group: FakeGroup = {
        id: `rgrp_${String(this.groups.length + 1).padStart(32, '0')}`,
        name: null,
        repoUrl,
        branch: typeof input['branch'] === 'string' ? input['branch'] : null,
        task: String(input['task'] ?? ''),
        status: 'running',
        totalCostKurus: null,
        runs: runs.map((run) => ({
          id: run.id,
          agent: run.agent,
          status: run.status,
          machineId: run.machineId,
          destroyOnFinish: input['destroyOnFinish'] === true,
          failureReason: null,
          durationSeconds: null,
          machineSeconds: 0,
          costKurus: null,
          exitCode: null,
          changedFiles: null,
          diffStat: null,
          startedAt: run.startedAt,
          finishedAt: null,
        })),
        createdAt: '2026-12-06T10:30:00.000Z',
      };
      this.groups.unshift(group);
      return data(res, 202, group);
    }
    const group = this.groups.find((g) => g.id === segments[1]);
    if (!group) return error(res, 404, 'AGENT_RUN_GROUP_NOT_FOUND', 'not found');
    if (segments.length === 2 && method === 'GET') return data(res, 200, group);
    return error(res, 404, 'NOT_FOUND');
  }

  private handleRuns(method: string, segments: string[], url: URL, body: unknown, res: ServerResponse): void {
    if (this.options.runsDisabled) return error(res, 404, 'AGENT_RUNS_DISABLED', 'off');
    if (segments.length === 1 && method === 'POST') {
      const input = (body ?? {}) as Record<string, unknown>;
      if (this.options.runLimitFull) return error(res, 409, 'AGENT_RUN_LIMIT', 'limit', { limit: 5 });
      const repoUrl = String(input['repoUrl'] ?? '');
      if (!/^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\/[^/@]+\/[^/@]+$/.test(repoUrl)) {
        return error(res, 400, 'REPO_URL_INVALID', 'bad repo', { reason: 'host' });
      }
      const run = fakeRun({
        status: 'queued',
        repoUrl,
        branch: typeof input['branch'] === 'string' ? input['branch'] : null,
        task: String(input['task'] ?? ''),
        agent: String(input['agent'] ?? 'claude-code'),
        size: typeof input['size'] === 'string' ? input['size'] : 'small',
        timeoutMinutes: typeof input['timeoutMinutes'] === 'number' ? input['timeoutMinutes'] : 30,
        destroyOnFinish: input['destroyOnFinish'] === true,
        secrets: Array.isArray(input['secrets']) ? (input['secrets'] as string[]) : [],
        machineId: null,
        exitCode: null,
        changedFiles: null,
        diffStat: null,
        outputTail: null,
        startedAt: null,
        finishedAt: null,
      });
      this.runs.unshift(run);
      this.advancing.add(run.id);
      return data(res, 202, run);
    }
    if (segments.length === 1 && method === 'GET') {
      const status = url.searchParams.get('status');
      const agent = url.searchParams.get('agent');
      const page = Number(url.searchParams.get('page') ?? '1');
      const limit = Math.min(Number(url.searchParams.get('limit') ?? '20'), 50);
      const filtered = this.runs.filter((r) => (!status || r.status === status) && (!agent || r.agent === agent));
      return send(res, 200, {
        data: filtered.slice((page - 1) * limit, page * limit),
        pagination: { page, limit, total: filtered.length, totalPages: Math.max(1, Math.ceil(filtered.length / limit)) },
        meta: { timestamp: 'x' },
      });
    }
    const run = this.runs.find((r) => r.id === segments[1]);
    if (!run) return error(res, 404, 'AGENT_RUN_NOT_FOUND', 'not found');
    if (segments.length === 2 && method === 'GET') {
      this.advanceRun(run);
      return data(res, 200, run);
    }
    if (segments.length === 3 && segments[2] === 'cancel' && method === 'POST') {
      if (['succeeded', 'failed', 'timed_out', 'cancelled'].includes(run.status)) {
        return error(res, 409, 'AGENT_RUN_NOT_CANCELLABLE', 'ended', { status: run.status });
      }
      run.cancelRequested = true;
      return data(res, 202, run);
    }
    if (segments.length === 3 && segments[2] === 'output' && method === 'GET') {
      if (this.options.runOutputUnavailable || run.status !== 'running') {
        return error(res, 409, 'INVALID_STATE', 'no live output');
      }
      this.streamed.add(run.id);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-sse-data-encoding': 'json' });
      res.end('event: stdout\ndata: "hello from the agent\\n"\n\nevent: exit\ndata: 0\n\n');
      return;
    }
    return error(res, 404, 'NOT_FOUND');
  }

  private budgetView(b: Record<string, unknown>): Record<string, unknown> {
    const limit = b['limitKurus'] as number;
    const spent = this.budgetSpentKurus;
    const used = Math.floor((spent * 100) / limit);
    return {
      ...b,
      spentKurus: spent,
      usedPercent: used,
      state: used >= 100 ? 'exceeded' : used >= (b['warnPercent'] as number) ? 'warning' : 'ok',
    };
  }

  private handleBudgets(method: string, segments: string[], body: unknown, res: ServerResponse): void {
    const input = (body ?? {}) as Record<string, unknown>;
    if (segments.length === 2 && method === 'GET') {
      return data(res, 200, {
        periodStart: '2026-11-30T21:00:00.000Z',
        periodEnd: '2026-12-31T21:00:00.000Z',
        organizationSpentKurus: this.budgetSpentKurus,
        items: this.budgets.map((b) => this.budgetView(b)),
      });
    }
    if (segments.length === 2 && method === 'POST') {
      const sandboxId = (input['sandboxId'] as string | undefined) ?? null;
      const existing = this.budgets.find((b) => b['sandboxId'] === sandboxId);
      if (existing) return error(res, 409, 'BUDGET_EXISTS', 'exists', { budgetId: existing['id'] });
      const machine = sandboxId ? this.machines.find((m) => m.sandboxId === sandboxId) : null;
      const budget = {
        id: `bdg_${this.budgets.length + 1}`,
        scope: sandboxId ? 'machine' : 'organization',
        sandboxId,
        sandboxName: machine?.name ?? null,
        limitKurus: input['limitKurus'],
        warnPercent: input['warnPercent'] ?? 80,
        action: input['action'] ?? 'pause',
      };
      this.budgets.push(budget);
      return data(res, 201, this.budgetView(budget));
    }
    const budget = this.budgets.find((b) => b['id'] === segments[2]);
    if (!budget) return error(res, 404, 'BUDGET_NOT_FOUND', 'not found');
    if (method === 'PATCH') {
      Object.assign(budget, input);
      return data(res, 200, this.budgetView(budget));
    }
    if (method === 'DELETE') {
      this.budgets = this.budgets.filter((b) => b !== budget);
      res.writeHead(204).end();
      return;
    }
    return error(res, 404, 'NOT_FOUND');
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://fake');
    this.requests.push({
      method,
      url: `${url.pathname}${url.search}`,
      authorization: req.headers.authorization,
      userAgent: req.headers['user-agent'],
      body,
    });
    const valid = this.options.validKeys ?? [TEST_KEY];
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!valid.includes(token)) return error(res, 401, 'INVALID_API_KEY', 'API key is invalid');

    const segments = url.pathname.split('/').filter(Boolean);
    if (method === 'GET' && url.pathname === '/me') {
      if (this.options.meError) return error(res, this.options.meError.status, this.options.meError.code);
      return data(res, 200, { ...ME, features: { ...ME.features, disks: this.options.disksFeature === true } });
    }
    if (method === 'GET' && url.pathname === '/credits') return data(res, 200, this.options.credit ?? CREDIT);
    if (method === 'GET' && url.pathname === '/workspace') return data(res, 200, this.workspace());
    if (method === 'PUT' && url.pathname === '/workspace/size') {
      const disk = this.workspace();
      const sizeGib = (body as { sizeGib?: unknown } | null)?.sizeGib;
      const choices = disk['choices'] as number[];
      if (typeof sizeGib !== 'number' || !choices.includes(sizeGib)) {
        return error(res, 402, 'WORKSPACE_SIZE_NOT_ALLOWED', 'Your plan does not allow this disk size');
      }
      if (typeof disk['sizeGib'] === 'number' && sizeGib < disk['sizeGib']) {
        return error(res, 409, 'WORKSPACE_SHRINK_REFUSED', 'The persistent disk cannot be made smaller');
      }
      this.options.workspace = { ...disk, pendingSizeGib: sizeGib === disk['sizeGib'] ? null : sizeGib };
      return data(res, 200, this.options.workspace);
    }
    if (method === 'GET' && url.pathname === '/credits/ledger') {
      const limit = Number(url.searchParams.get('limit') ?? '20');
      return data(res, 200, { items: (this.options.ledger ?? []).slice(0, limit), nextCursor: null });
    }
    if (segments[0] === 'credits' && segments[1] === 'budgets') return this.handleBudgets(method, segments, body, res);
    if (segments[0] === 'snapshots') return this.handleSnapshots(method, segments, url, body, res);
    if (segments[0] === 'agent-runs') return this.handleRuns(method, segments, url, body, res);
    if (segments[0] === 'agent-run-groups') return this.handleGroups(method, segments, body, res);
    if (segments[0] === 'disks') return this.handleDisks(method, segments, url, body, res);
    if (segments[0] !== 'sandboxes') return error(res, 404, 'NOT_FOUND');

    if (segments.length === 1 && method === 'GET') {
      const search = url.searchParams.get('search');
      const status = url.searchParams.get('status');
      const page = Number(url.searchParams.get('page') ?? '1');
      const limit = Math.min(Number(url.searchParams.get('limit') ?? '20'), this.options.pageCap ?? 100);
      const filtered = this.machines.filter(
        (m) => (!search || m.name.toLowerCase().includes(search.toLowerCase())) && (!status || m.status === status),
      );
      const items = filtered.slice((page - 1) * limit, page * limit);
      const list: FakeListResponse = {
        quota: { used: this.machines.length, limit: this.options.quotaLimit ?? 2 },
        data: items.map(toResponse),
        pagination: { page, limit, total: filtered.length, totalPages: Math.ceil(filtered.length / limit) },
        meta: { timestamp: 'x' },
      };
      return send(res, 200, list);
    }
    if (segments.length === 1 && method === 'POST') {
      const input = body as Record<string, unknown>;
      if (this.options.creditExhausted) return error(res, 402, 'CREDIT_INSUFFICIENT', 'Balance is not enough');
      if (this.options.budgetExceeded) return error(res, 402, 'BUDGET_EXCEEDED', 'Budget used up');
      if (this.options.quotaFull) return error(res, 402, 'PLAN_LIMIT_MACHINES', 'Machine quota reached');
      if (this.options.quotaFullDetailed) {
        const { paymentsEnabled } = this.options.quotaFullDetailed;
        return error(res, 402, 'PLAN_LIMIT_MACHINES', 'server text', {
          resource: 'machines',
          limit: 2,
          used: 2,
          planBased: true,
          paymentsEnabled,
          ...(paymentsEnabled ? { upgradeUrl: '/panel/planlar' } : {}),
        });
      }
      const desktop = typeof input.templateCode === 'string' && DESKTOP_TEMPLATES.has(input.templateCode);
      const size: FakeSize = isFakeSize(input.size) ? input.size : desktop ? 'medium' : 'small';
      if (desktop && size === 'small') {
        return error(res, 400, 'DESKTOP_SIZE_TOO_SMALL', 'A desktop machine needs at least the medium size', {
          size,
          minSize: 'medium',
        });
      }
      const lim = this.options.sizeLimits;
      if (lim) {
        const fits = (s: FakeSize) =>
          SIZE_PRESETS[s].vcpu <= lim.maxVcpu && SIZE_PRESETS[s].memoryMib <= lim.maxMemoryMib;
        if (!fits(size)) {
          return error(res, 402, 'PLAN_LIMIT_SIZE', `Machine size ${size} is above your plan limit`, {
            size,
            ...SIZE_PRESETS[size],
            ...lim,
            allowedSizes: (Object.keys(SIZE_PRESETS) as FakeSize[]).filter(fits),
          });
        }
      }
      if (typeof input.snapshotId === 'string') {
        if (Array.isArray(input.tools) && input.tools.length > 0) return error(res, 400, 'TOOLS_WITH_SNAPSHOT');
        const source = this.snapshots.find((s) => s.snapshotId === input.snapshotId);
        if (!source) return error(res, 404, 'SNAPSHOT_NOT_FOUND', 'Snapshot not found');
        if (source.status !== 'ready') return error(res, 409, 'SNAPSHOT_NOT_READY');
      }
      const name = String(input.name);
      if (name.startsWith('hb-') && this.generatedRejected < (this.options.takenGeneratedNames ?? 0)) {
        this.generatedRejected += 1;
        return error(res, 409, 'NAME_TAKEN');
      }
      if (this.machines.some((m) => m.name === name)) return error(res, 409, 'NAME_TAKEN');
      // ADR-diskler §3: diskId (id or name) / newDisk; both → 400 VALIDATION disk_conflict.
      let disk: FakeDisk | undefined;
      if (input.diskId !== undefined || input.newDisk !== undefined) {
        if (this.options.disksDisabled) return error(res, 400, 'DISKS_DISABLED', 'Disks are not enabled');
        if (input.diskId !== undefined && input.newDisk !== undefined) {
          return error(res, 400, 'VALIDATION', 'disk_conflict: use only one of diskId or newDisk');
        }
        if (typeof input.diskId === 'string') {
          disk = this.findDisk(input.diskId);
          if (!disk) return error(res, 404, 'DISK_NOT_FOUND', 'Disk not found');
          if (disk.attachedMachine) {
            return error(res, 409, 'DISK_IN_USE', 'in use', { sandboxId: disk.attachedMachine.id, name: disk.name });
          }
        } else {
          const nd = input.newDisk as { name?: unknown; sizeGib?: unknown };
          if (typeof nd.name !== 'string' || ![20, 50, 100].includes(nd.sizeGib as number)) {
            return error(res, 400, 'VALIDATION', 'newDisk');
          }
          if (this.findDisk(nd.name)) return error(res, 409, 'DISK_NAME_TAKEN', 'taken', { name: nd.name });
          if (this.diskLimitError(res)) return;
          disk = fakeDisk({ name: nd.name, sizeGib: nd.sizeGib as number });
          this.disks.push(disk);
        }
      }
      const machine = fakeMachine({
        name,
        status: 'creating',
        size,
        autoPause: input.autoPause !== false,
        templateCode: typeof input.templateCode === 'string' ? input.templateCode : 'standard',
        sourceSnapshotId: typeof input.snapshotId === 'string' ? input.snapshotId : null,
        lastActiveAt: null,
        ...(disk ? { workspaceSizeMib: disk.sizeMib, diskId: disk.id, diskName: disk.name } : {}),
      });
      this.machines.push(machine);
      if (disk) {
        disk.state = 'attached';
        disk.attachedMachine = { id: machine.sandboxId, name: machine.name };
      }
      const warnings = this.options.disksFeature && !disk ? ['EPHEMERAL_WORKSPACE'] : [];
      return data(res, 201, toResponse(machine), warnings);
    }
    const machine = this.machines.find((m) => m.sandboxId === segments[1]);
    if (!machine) return error(res, 404, 'SANDBOX_NOT_FOUND', 'Machine not found');
    if (segments.length === 2 && method === 'GET') return data(res, 200, toDetailResponse(machine));
    if (segments.length === 3 && segments[2] === 'usage' && method === 'GET') {
      const running = machine.status === 'running';
      const budget = this.budgets.find((b) => b['sandboxId'] === machine.sandboxId) ?? null;
      return data(res, 200, {
        sandboxId: machine.sandboxId,
        status: machine.status,
        monthSpentKurus: this.budgetSpentKurus,
        hourlyRateKurus: running ? 480 : 0,
        runningRateKurusPerHour: 480,
        currentRun: running ? { startedAt: '2026-12-05T10:00:00.000Z', minutes: 75, costKurus: 600 } : null,
        budget: budget ? this.budgetView(budget) : null,
      });
    }
    if (segments.length === 2 && method === 'PATCH') {
      const input = body as Record<string, unknown>;
      if (input.autoPause === false && !this.options.autoPauseOptional) {
        return error(res, 403, 'AUTO_PAUSE_REQUIRED', 'server text', {
          resource: 'autoPauseOff',
          paymentsEnabled: false,
        });
      }
      if (typeof input.idleTimeoutMinutes === 'number') {
        const requested = input.idleTimeoutMinutes;
        if (requested < 5 || requested > 15) {
          return error(res, 400, 'IDLE_TIMEOUT_OUT_OF_RANGE', 'server text', { min: 5, max: 15, requested });
        }
        machine.idleTimeoutMinutes = requested;
      }
      if (typeof input.autoPause === 'boolean') machine.autoPause = input.autoPause;
      return data(res, 200, toResponse(machine));
    }
    const action = segments[2];
    if (method === 'POST' && action === 'pause') {
      if (machine.status !== 'running') return error(res, 409, 'INVALID_STATE');
      machine.status = 'paused';
      machine.pausedReason = 'user';
      return data(res, 201, toResponse(machine));
    }
    if (method === 'POST' && action === 'resume') {
      if (machine.status !== 'paused') return error(res, 409, 'INVALID_STATE');
      machine.status = 'running';
      machine.pausedReason = null;
      return data(res, 201, toResponse(machine));
    }
    if (method === 'POST' && action === 'stop') {
      if (machine.status === 'stopped') return error(res, 409, 'INVALID_STATE');
      machine.status = 'stopped';
      return data(res, 201, toResponse(machine));
    }
    if (method === 'POST' && action === 'destroy') {
      this.machines = this.machines.filter((m) => m !== machine);
      for (const disk of this.disks.filter((d) => d.attachedMachine?.id === machine.sandboxId)) {
        disk.state = 'idle';
        disk.attachedMachine = null;
      }
      return data(res, 201, toResponse(machine));
    }
    return error(res, 404, 'NOT_FOUND');
  }
}

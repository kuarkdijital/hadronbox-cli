import { setTimeout as sleep } from 'node:timers/promises';
import { booleanValue, stringValue } from '../args/parse';
import { resolveMachine } from '../api/resolve-machine';
import {
  isFinalSnapshot,
  listSnapshots,
  parseSnapshot,
  resolveSnapshot,
  SNAPSHOT_NAME_PATTERN,
  type Snapshot,
} from '../api/snapshots';
import { cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { formatDateTime, formatMib, renderTable } from '../format';
import { apiPath, type ApiClient } from '../http/client';
import type { Lang, Localized } from '../i18n';
import type { CommandContext, CommandSpec } from './types';

/** `--wait` polling: every 2 s, at most 15 minutes. Mutable so tests do not have to wait. */
export const SNAPSHOT_WAIT = { intervalMs: 2000, timeoutMs: 15 * 60_000 };

const STATUS_LABEL: Readonly<Record<string, Localized>> = {
  pending: { tr: 'bekliyor', en: 'pending' },
  creating: { tr: 'alınıyor', en: 'creating' },
  ready: { tr: 'hazır', en: 'ready' },
  failed: { tr: 'başarısız', en: 'failed' },
};

function snapshotStatus(status: string, lang: Lang): string {
  return STATUS_LABEL[status]?.[lang] ?? status;
}

function sizeText(snapshot: Snapshot): string {
  return snapshot.sizeBytes === null ? '-' : formatMib(Math.ceil(snapshot.sizeBytes / (1024 * 1024)));
}

function snapshotArg(ctx: CommandContext): string {
  const ref = ctx.args.positionals[0];
  if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<id|ad>' : '<id|name>' });
  return ref;
}

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: { tr: 'Snapshot’ları listeler', en: 'List snapshots' },
  usage: 'snapshots ls',
  examples: ['hb snapshots ls', 'hb snapshots ls --json'],
  maxPositionals: 0,
  async run(ctx) {
    const api = await ctx.services.api();
    const snapshots = await listSnapshots(api);
    const { lang } = ctx;
    const human =
      snapshots.length === 0
        ? lang === 'tr'
          ? 'Henüz snapshot’ın yok. Almak için: hb snapshots create <makine> --name <ad>'
          : 'You have no snapshots yet. Take one: hb snapshots create <machine> --name <name>'
        : renderTable(
            lang === 'tr'
              ? ['AD', 'DURUM', 'BOYUT', 'KAYNAK MAKİNE', 'OLUŞTURULMA']
              : ['NAME', 'STATUS', 'SIZE', 'SOURCE MACHINE', 'CREATED'],
            snapshots.map((s) => [
              s.name,
              snapshotStatus(s.status, lang),
              sizeText(s),
              s.sourceMachineName ?? '-',
              formatDateTime(s.createdAt, lang),
            ]),
          );
    ctx.out.result(
      human,
      snapshots.map((s) => s.raw),
    );
  },
};

/** Polls the list until the snapshot is ready or failed; SNAPSHOT_WAIT_TIMEOUT (exit 7) after the limit. */
async function waitUntilFinal(api: ApiClient, ctx: CommandContext, snapshot: Snapshot): Promise<Snapshot> {
  const deadline = Date.now() + SNAPSHOT_WAIT.timeoutMs;
  let current = snapshot;
  let shown = snapshot.status;
  while (!isFinalSnapshot(current)) {
    if (Date.now() >= deadline) {
      throw cliError('SNAPSHOT_WAIT_TIMEOUT', {
        name: snapshot.name,
        minutes: Math.round(SNAPSHOT_WAIT.timeoutMs / 60_000),
      });
    }
    await sleep(SNAPSHOT_WAIT.intervalMs);
    current = await resolveSnapshot(api, snapshot.id);
    if (current.status !== shown && !ctx.out.json) {
      shown = current.status;
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Snapshot durumu: ${snapshotStatus(current.status, 'tr')}`
          : `Snapshot status: ${snapshotStatus(current.status, 'en')}`,
      );
    }
  }
  return current;
}

const createCommand: CommandSpec = {
  name: 'create',
  aliases: ['new'],
  summary: {
    tr: 'Makinenin snapshot’ını alır (arka planda); snapshot adını stdout’a yazar',
    en: 'Take a snapshot of a machine (in the background); prints the snapshot name on stdout',
  },
  usage: 'snapshots create <makine> --name <ad> [--wait]',
  examples: [
    'hb snapshots create web --name web-ilk',
    'hb snapshots create web --name web-ilk --wait',
    'hb machines create --from-snapshot web-ilk',
  ],
  notes: {
    tr: 'Snapshot makinenin tüm diskini (kurulu yazılımlar dahil) kopyalar; makine çalışır ya da duraklatılmış olmalı. Durum: hb snapshots ls. Snapshot’tan makine açarken araç seçilemez.',
    en: 'A snapshot copies the whole machine disk (installed software included); the machine must be running or paused. State: hb snapshots ls. Tools cannot be chosen when a machine is created from a snapshot.',
  },
  maxPositionals: 1,
  options: {
    name: {
      type: 'string',
      valueName: 'ad',
      description: {
        tr: 'Snapshot adı (küçük harf, rakam, "-"; 2–40 karakter)',
        en: 'Snapshot name (lowercase letters, digits, "-"; 2–40 characters)',
      },
    },
    wait: {
      type: 'boolean',
      description: {
        tr: 'Snapshot hazır (ready) ya da başarısız (failed) olana kadar bekle',
        en: 'Wait until the snapshot is ready or failed',
      },
    },
  },
  async run(ctx) {
    const ref = ctx.args.positionals[0];
    if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<makine>' : '<machine>' });
    const name = stringValue(ctx.args.values, 'name');
    if (name === undefined) throw cliError('MISSING_ARGUMENT', { name: '--name' });
    if (!SNAPSHOT_NAME_PATTERN.test(name)) {
      throw cliError('INVALID_OPTION_VALUE', {
        option: '--name',
        value: name,
        allowed:
          ctx.lang === 'tr'
            ? 'küçük harf, rakam, "-" (2–40 karakter)'
            : 'lowercase letters, digits, "-" (2–40 characters)',
      });
    }
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const queued = await api.post('/snapshots', parseSnapshot, { body: { sandboxId: machine.id, name } });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Snapshot sıraya alındı: ${queued.name} (durum: ${snapshotStatus(queued.status, 'tr')}). Hazır olunca makine açabilirsin: hb machines create --from-snapshot ${queued.name}`
          : `Snapshot queued: ${queued.name} (status: ${snapshotStatus(queued.status, 'en')}). When ready, create a machine: hb machines create --from-snapshot ${queued.name}`,
      );
    }
    if (!booleanValue(ctx.args.values, 'wait')) {
      ctx.out.result(queued.name, queued.raw);
      return;
    }
    const done = await waitUntilFinal(api, ctx, queued);
    if (done.status === 'failed') {
      throw cliError('SNAPSHOT_FAILED', { name: done.name, reason: done.statusReason ?? '-' });
    }
    ctx.out.result(done.name, done.raw);
  },
};

const removeCommand: CommandSpec = {
  name: 'rm',
  aliases: ['delete'],
  summary: {
    tr: 'Snapshot’ı siler (onay ister; --yes ile atlanır)',
    en: 'Delete a snapshot (asks first; --yes skips)',
  },
  usage: 'snapshots rm <id|ad> [--yes]',
  examples: ['hb snapshots rm web-ilk', 'hb snapshots rm web-ilk --yes'],
  notes: {
    tr: 'Silinen snapshot geri getirilemez; ondan açılmış makineler etkilenmez.',
    en: 'A deleted snapshot cannot be restored; machines already created from it are not affected.',
  },
  maxPositionals: 1,
  options: {
    yes: { type: 'boolean', short: 'y', description: { tr: 'Onay sorma', en: 'Do not ask for confirmation' } },
  },
  async run(ctx) {
    const ref = snapshotArg(ctx);
    const api = await ctx.services.api();
    const snapshot = await resolveSnapshot(api, ref);
    if (!booleanValue(ctx.args.values, 'yes')) {
      if (!ctx.interactive) throw cliError('CONFIRMATION_REQUIRED');
      const question =
        ctx.lang === 'tr'
          ? `"${snapshot.name}" snapshot’ı silinsin mi? Bu işlem geri alınamaz.`
          : `Delete snapshot "${snapshot.name}"? This cannot be undone.`;
      if (!(await ctx.prompt.confirm(question, ctx.lang))) {
        ctx.out.info(ctx.lang === 'tr' ? 'Silme iptal edildi.' : 'Deletion cancelled.');
        return ExitCode.OK;
      }
    }
    await api.delete(apiPath`/snapshots/${snapshot.id}`, () => undefined);
    ctx.out.result(ctx.lang === 'tr' ? `Snapshot silindi: ${snapshot.name}` : `Snapshot deleted: ${snapshot.name}`, {
      snapshotId: snapshot.id,
      name: snapshot.name,
      deleted: true,
    });
    return ExitCode.OK;
  },
};

export const SNAPSHOTS_SUBCOMMANDS: readonly CommandSpec[] = [listCommand, createCommand, removeCommand];

export const snapshotsCommand: CommandSpec = {
  name: 'snapshots',
  aliases: ['snapshot'],
  summary: { tr: 'Snapshot’lar (ls, create, rm)', en: 'Snapshots (ls, create, rm)' },
  usage: 'snapshots <alt komut> [makine|id] [seçenekler]',
  examples: ['hb snapshots ls', 'hb snapshots create web --name web-ilk --wait', 'hb snapshots rm web-ilk'],
  subcommands: SNAPSHOTS_SUBCOMMANDS,
};

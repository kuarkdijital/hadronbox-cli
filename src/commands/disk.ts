import { parseWorkspaceDisk, type WorkspaceDisk } from '../api/workspace';
import { cliError } from '../errors/cli-error';
import { renderFields } from '../format';
import { apiPath } from '../http/client';
import type { Lang } from '../i18n';
import { formatKurus } from './credits';
import type { CommandSpec } from './types';

const SIZES = ['20', '50', '100'] as const;

const REASONS: Readonly<Record<string, { tr: string; en: string }>> = {
  host_agent: { tr: 'sunucu güncelleniyor', en: 'the server is being updated' },
  host_capacity: { tr: 'sunucuda yer yok', en: 'no room on the server' },
  in_transition: { tr: 'disk taşınıyor ya da geri yükleniyor', en: 'the disk is being moved or restored' },
  lost: { tr: 'disk kayıp', en: 'the disk is lost' },
};

function render(disk: WorkspaceDisk, lang: Lang): string {
  const tr = lang === 'tr';
  const fields: Array<readonly [string, string]> = [
    [tr ? 'Boyut' : 'Size', disk.sizeGib === null ? (tr ? 'henüz yok' : 'none yet') : `${disk.sizeGib} GB`],
  ];
  if (disk.pendingSizeGib !== null) {
    fields.push([
      tr ? 'Bekleyen' : 'Pending',
      tr
        ? `${disk.pendingSizeGib} GB (bir sonraki soğuk açılışta uygulanır)`
        : `${disk.pendingSizeGib} GB (applied at the next cold boot)`,
    ]);
  }
  fields.push([tr ? 'Seçenekler' : 'Choices', disk.choices.map((gib) => `${gib} GB`).join(', ') || '-']);
  fields.push([
    tr ? `${disk.includedGib} GB üstü` : `Above ${disk.includedGib} GB`,
    disk.extraPricePerGibMonthKurus <= 0
      ? tr
        ? 'ücretsiz'
        : 'free'
      : tr
        ? `GB başına ayda ${formatKurus(disk.extraPricePerGibMonthKurus)}`
        : `${formatKurus(disk.extraPricePerGibMonthKurus)} per GB a month`,
  ]);
  if (!disk.growAvailable && disk.unavailableReason !== null) {
    const reason = REASONS[disk.unavailableReason]?.[lang] ?? disk.unavailableReason;
    fields.push([tr ? 'Büyütme' : 'Grow', tr ? `şu an kapalı: ${reason}` : `unavailable now: ${reason}`]);
  }
  return renderFields(fields);
}

const growCommand: CommandSpec = {
  name: 'grow',
  summary: {
    tr: 'Kalıcı diski büyütür (20, 50 ya da 100 GB; yalnız büyütme, veriler korunur)',
    en: 'Make the persistent disk larger (20, 50 or 100 GB; grow only, data kept)',
  },
  usage: 'disk grow <20|50|100>',
  examples: ['hb disk grow 50', 'hb disk grow 100 --json'],
  notes: {
    tr: 'Henüz diskin yoksa bu boyutla oluşturulur. Varsa yeni boyut bir sonraki soğuk açılışta uygulanır: makine silinip yeni makine açıldığında ya da makine yeniden başlatıldığında. Duraklatma / devam ettirme boyutu değiştirmez.',
    en: 'Without a disk it is created with this size. Otherwise the size is applied at the next cold boot: when a new machine starts after the current one is deleted, or when the machine is restarted. Pause / resume keep the size.',
  },
  maxPositionals: 1,
  async run(ctx) {
    const raw = ctx.args.positionals[0];
    if (raw === undefined) throw cliError('MISSING_ARGUMENT', { name: 'size' });
    if (!(SIZES as readonly string[]).includes(raw)) {
      throw cliError('INVALID_OPTION_VALUE', { option: 'size', value: raw, allowed: SIZES.join(', ') });
    }
    const api = await ctx.services.api();
    const disk = await api.put(apiPath`/workspace/size`, parseWorkspaceDisk, { body: { sizeGib: Number(raw) } });
    ctx.out.result(render(disk, ctx.lang), disk.raw);
  },
};

export const DISK_SUBCOMMANDS: readonly CommandSpec[] = [growCommand];

export const diskCommand: CommandSpec = {
  name: 'disk',
  summary: {
    tr: 'Kalıcı /workspace diskinin boyutunu, seçenekleri ve 20 GB üstü fiyatı gösterir',
    en: 'Show your persistent /workspace disk size, the choices and the price above 20 GB',
  },
  usage: 'disk [grow <20|50|100>]',
  examples: ['hb disk', 'hb disk --json', 'hb disk grow 50'],
  maxPositionals: 0,
  subcommands: DISK_SUBCOMMANDS,
  async run(ctx) {
    const api = await ctx.services.api();
    const disk = await api.get(apiPath`/workspace`, parseWorkspaceDisk);
    ctx.out.result(render(disk, ctx.lang), disk.raw);
  },
};

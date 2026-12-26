import { booleanValue, stringValue } from '../args/parse';
import {
  DISK_NAME_PATTERN,
  DISK_SIZES,
  parseDisk,
  parseDiskDeletion,
  parseDiskLimits,
  responseWarnings,
  type Disk,
  type DiskLimits,
} from '../api/disks';
import { parseWorkspaceDisk, type WorkspaceDisk } from '../api/workspace';
import { CliError, cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { formatDateTime, renderFields, renderTable } from '../format';
import { apiPath, type ApiClient } from '../http/client';
import { isRecord, type JsonObject } from '../json';
import type { Lang, Localized } from '../i18n';
import { formatKurus } from './credits';
import type { CommandContext, CommandSpec } from './types';

const MAX_PAGES = 50;

const REASONS: Readonly<Record<string, { tr: string; en: string }>> = {
  host_agent: { tr: 'sunucu güncelleniyor', en: 'the server is being updated' },
  host_capacity: { tr: 'sunucuda yer yok', en: 'no room on the server' },
  in_transition: { tr: 'disk taşınıyor ya da geri yükleniyor', en: 'the disk is being moved or restored' },
  lost: { tr: 'disk kayıp', en: 'the disk is lost' },
};

/** The legacy single-disk view (`GET /workspace`, `PUT /workspace/size`): `hb disk` while named disks are off. */
function renderWorkspace(disk: WorkspaceDisk, lang: Lang): string {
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

const STATE_LABELS: Readonly<Record<string, Localized>> = {
  idle: { tr: 'boşta', en: 'idle' },
  attached: { tr: 'takılı', en: 'attached' },
  moving: { tr: 'taşınıyor', en: 'moving' },
  lost: { tr: 'kayıp', en: 'lost' },
};

/** API contract: an unknown state reads as "unavailable". */
function stateLabel(state: string, lang: Lang): string {
  return STATE_LABELS[state]?.[lang] ?? (lang === 'tr' ? `kullanılamıyor (${state})` : `unavailable (${state})`);
}

function sizeText(disk: Disk): string {
  return disk.pendingSizeGib === null ? `${disk.sizeGib} GB` : `${disk.sizeGib} GB → ${disk.pendingSizeGib} GB`;
}

function monthlyText(kurus: number, lang: Lang): string {
  if (kurus <= 0) return lang === 'tr' ? 'ücretsiz' : 'free';
  return lang === 'tr' ? `ayda ${formatKurus(kurus)}` : `${formatKurus(kurus)} a month`;
}

function ownerText(disk: Disk, lang: Lang): string {
  if (disk.owner === null) return lang === 'tr' ? 'kuruluş' : 'organization';
  return disk.ownerLeft ? `${disk.owner.name} (${lang === 'tr' ? 'ayrıldı' : 'left'})` : disk.owner.name;
}

function requireDiskArg(ctx: CommandContext, index = 0): string {
  const ref = ctx.args.positionals[index];
  if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: '<disk>' });
  return ref;
}

function requireNewName(ctx: CommandContext, index: number, label: { tr: string; en: string }): string {
  const name = ctx.args.positionals[index];
  if (name === undefined) throw cliError('MISSING_ARGUMENT', { name: label[ctx.lang] });
  if (!DISK_NAME_PATTERN.test(name)) throw cliError('INVALID_DISK_NAME', { name });
  return name;
}

function sizeValue(raw: string | undefined, option: string): number {
  if (raw === undefined) throw cliError('MISSING_ARGUMENT', { name: option });
  if (!(DISK_SIZES as readonly string[]).includes(raw)) {
    throw cliError('INVALID_OPTION_VALUE', { option, value: raw, allowed: DISK_SIZES.join(', ') });
  }
  return Number(raw);
}

/** `GET /me` → `features.disks` (ADR-diskler §11: the CLI shows named disks only while the switch is `on`). */
async function disksEnabled(api: ApiClient): Promise<boolean> {
  return api.get('/me', (value) => isRecord(value) && isRecord(value.features) && value.features.disks === true);
}

async function listDisks(api: ApiClient): Promise<{ disks: Disk[]; limits: DiskLimits | null; raw: JsonObject }> {
  const disks: Disk[] = [];
  let limits: DiskLimits | null = null;
  let rawLimits: JsonObject | null = null;
  let rawPricing: JsonObject | null = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await api.requestPage('/disks', parseDisk, { query: { page, limit: 100 } });
    disks.push(...result.data);
    if (page === 1) {
      try {
        if (result.extra.limits !== undefined) {
          limits = parseDiskLimits(result.extra.limits);
          rawLimits = result.extra.limits as JsonObject;
        }
        if (isRecord(result.extra.pricing)) rawPricing = result.extra.pricing as JsonObject;
      } catch (error) {
        throw cliError('UNEXPECTED_RESPONSE', { status: 200 }, { cause: error });
      }
    }
    if (page >= result.pagination.totalPages || result.data.length === 0) break;
  }
  return { disks, limits, raw: { disks: disks.map((d) => d.raw), limits: rawLimits, pricing: rawPricing } };
}

function limitsLine(limits: DiskLimits, lang: Lang): string {
  return lang === 'tr'
    ? `Sınır: ${limits.usedDisks}/${limits.maxDisks} disk · ${limits.usedTotalGib}/${limits.maxTotalGib} GB`
    : `Limit: ${limits.usedDisks}/${limits.maxDisks} disks · ${limits.usedTotalGib}/${limits.maxTotalGib} GB`;
}

async function runList(ctx: CommandContext, api: ApiClient): Promise<void> {
  const { disks, limits, raw } = await listDisks(api);
  const { lang } = ctx;
  let human: string;
  if (disks.length === 0) {
    human =
      lang === 'tr'
        ? 'Henüz disk yok. Makine verilerini kalıcı tutmak için: hb disk create <ad> (ya da hb create --new-disk <ad>)'
        : 'No disks yet. To keep machine data: hb disk create <name> (or hb create --new-disk <name>)';
  } else {
    // A team owner / admin sees other members' disks: the owner column appears once there is more than one owner.
    const owners = new Set(disks.map((d) => d.owner?.id ?? ''));
    const withOwner = owners.size > 1 || disks.some((d) => d.ownerLeft);
    const headers =
      lang === 'tr' ? ['AD', 'BOYUT', 'DURUM', 'MAKİNE', 'AYLIK'] : ['NAME', 'SIZE', 'STATE', 'MACHINE', 'MONTHLY'];
    if (withOwner) headers.push(lang === 'tr' ? 'SAHİP' : 'OWNER');
    human = renderTable(
      headers,
      disks.map((d) => {
        const row = [
          d.name,
          sizeText(d),
          stateLabel(d.state, lang),
          d.attachedMachine?.name ?? '-',
          monthlyText(d.monthlyEstimateKurus, lang),
        ];
        if (withOwner) row.push(ownerText(d, lang));
        return row;
      }),
    );
  }
  if (limits !== null) human += `\n${limitsLine(limits, lang)}`;
  ctx.out.result(human, raw);
}

function renderDisk(disk: Disk, lang: Lang): string {
  const tr = lang === 'tr';
  const fields: Array<readonly [string, string]> = [
    [tr ? 'Ad' : 'Name', disk.name],
    [tr ? 'Kimlik' : 'Id', disk.id],
    [tr ? 'Boyut' : 'Size', `${disk.sizeGib} GB`],
  ];
  if (disk.pendingSizeGib !== null) {
    fields.push([
      tr ? 'Bekleyen' : 'Pending',
      tr
        ? `${disk.pendingSizeGib} GB (disk yeni bir makinede ya da soğuk yeniden başlatmada açılınca uygulanır)`
        : `${disk.pendingSizeGib} GB (applied when the disk next boots on a new VM)`,
    ]);
  }
  fields.push([tr ? 'Durum' : 'State', stateLabel(disk.state, lang)]);
  fields.push([tr ? 'Makine' : 'Machine', disk.attachedMachine?.name ?? '-']);
  fields.push([tr ? 'Sahip' : 'Owner', ownerText(disk, lang)]);
  fields.push([tr ? 'Oluşturulma' : 'Created', formatDateTime(disk.createdAt, lang)]);
  fields.push([
    tr ? 'Son yedek' : 'Last backup',
    disk.lastBackupAt === null ? '-' : formatDateTime(disk.lastBackupAt, lang),
  ]);
  fields.push([tr ? 'Aylık tahmin' : 'Monthly estimate', monthlyText(disk.monthlyEstimateKurus, lang)]);
  return renderFields(fields);
}

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: {
    tr: 'Disklerini listeler (boyut, durum, takılı makine, aylık tahmin, sınır)',
    en: 'List your disks (size, state, attached machine, monthly estimate, limit)',
  },
  usage: 'disk ls',
  examples: ['hb disk ls', 'hb disk ls --json'],
  notes: {
    tr: 'Takım kuruluşunda sahip / yönetici tüm diskleri görür (sahip sütunuyla); üye yalnız kendi disklerini.',
    en: 'In a team organization the owner / admins see every disk (with an owner column); a member sees their own.',
  },
  maxPositionals: 0,
  async run(ctx) {
    await runList(ctx, await ctx.services.api());
  },
};

const showCommand: CommandSpec = {
  name: 'show',
  aliases: ['status'],
  summary: { tr: 'Bir diskin ayrıntısı', en: 'Details of a disk' },
  usage: 'disk show <disk>',
  examples: ['hb disk show proje-a', 'hb disk show proje-a --json'],
  maxPositionals: 1,
  async run(ctx) {
    const ref = requireDiskArg(ctx);
    const api = await ctx.services.api();
    const disk = await api.get(apiPath`/disks/${ref}`, parseDisk);
    ctx.out.result(renderDisk(disk, ctx.lang), disk.raw);
  },
};

const createCommand: CommandSpec = {
  name: 'create',
  aliases: ['new'],
  summary: {
    tr: 'Yeni kalıcı disk oluşturur (20, 50 ya da 100 GB)',
    en: 'Create a persistent disk (20, 50 or 100 GB)',
  },
  usage: 'disk create <ad> [--size 20|50|100]',
  examples: ['hb disk create proje-a', 'hb disk create veri --size 50', 'hb create web --disk proje-a'],
  notes: {
    tr: 'Disk senindir: yalnız sen makineye takabilir ve büyütebilirsin. Disk var olduğu sürece (takılı olmasa da) ücretlenir; dahil GB üstü fiyat hb disk ls --json çıktısında (pricing). Ad: küçük harf, rakam ve "-" (2–40 karakter), kuruluşta benzersiz.',
    en: 'The disk is yours: only you can attach it to a machine or grow it. It is billed while it exists, attached or not; the price above the included GB is in hb disk ls --json (pricing). Name: lowercase letters, digits and "-" (2–40 characters), unique in the organization.',
  },
  maxPositionals: 1,
  options: {
    size: {
      type: 'string',
      valueName: DISK_SIZES.join('|'),
      choices: DISK_SIZES,
      description: {
        tr: 'Boyut, GB (varsayılan 20; paket en büyük boyutu belirler)',
        en: 'Size in GB (default 20; the package decides the largest size)',
      },
    },
  },
  async run(ctx) {
    const name = requireNewName(ctx, 0, { tr: '<ad>', en: '<name>' });
    const sizeGib = sizeValue(stringValue(ctx.args.values, 'size') ?? '20', '--size');
    const api = await ctx.services.api();
    const disk = await api.post('/disks', parseDisk, { body: { name, sizeGib } });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Makineye takmak için: hb create <makine> --disk ${disk.name}`
          : `To attach it to a machine: hb create <machine> --disk ${disk.name}`,
      );
    }
    ctx.out.result(
      ctx.lang === 'tr'
        ? `Disk oluşturuldu: ${disk.name} (${disk.sizeGib} GB)`
        : `Disk created: ${disk.name} (${disk.sizeGib} GB)`,
      disk.raw,
    );
  },
};

/** Old form `hb disk grow <size>` (CLI ≤ 0.7): the main disk through `PUT /workspace/size`. */
async function runLegacyGrow(ctx: CommandContext, raw: string): Promise<void> {
  const sizeGib = sizeValue(raw, 'size');
  const api = await ctx.services.api();
  // The deprecation hint only where the new form works (named disks on); an extra GET /me, best effort.
  const named = await disksEnabled(api).catch(() => false);
  const response = await api.send('PUT', apiPath`/workspace/size`, { body: { sizeGib } });
  let disk: WorkspaceDisk;
  try {
    disk = parseWorkspaceDisk(isRecord(response.body) && 'data' in response.body ? response.body.data : response.body);
  } catch (error) {
    throw cliError('UNEXPECTED_RESPONSE', { status: response.status }, { cause: error });
  }
  const warnings = responseWarnings(response.body);
  if (warnings.includes('DISK_NOT_AUTO_ATTACHED')) {
    ctx.out.warn(
      ctx.lang === 'tr'
        ? 'disk oluşturuldu ama yeni makinelere kendiliğinden takılmaz; seçmek için: hb create <makine> --disk <ad> (hb disk ls)'
        : 'the disk was created but is not attached to new machines by itself; choose it with: hb create <machine> --disk <name> (hb disk ls)',
    );
  }
  if (named) {
    ctx.out.info(
      ctx.lang === 'tr'
        ? `Not: "hb disk grow <boyut>" kullanımdan kalkıyor; ana diskini büyütür. Yeni biçim: hb disk grow <disk> ${raw}`
        : `Note: "hb disk grow <size>" is deprecated; it grows your main disk. New form: hb disk grow <disk> ${raw}`,
    );
  }
  ctx.out.result(
    renderWorkspace(disk, ctx.lang),
    warnings.length === 0 ? disk.raw : { ...disk.raw, meta: { warnings } },
  );
}

const growCommand: CommandSpec = {
  name: 'grow',
  summary: {
    tr: 'Diski büyütür (20, 50 ya da 100 GB; yalnız büyütme, veriler korunur)',
    en: 'Make a disk larger (20, 50 or 100 GB; grow only, data kept)',
  },
  usage: 'disk grow <disk> <20|50|100>',
  examples: ['hb disk grow 50', 'hb disk grow proje-a 50', 'hb disk grow proje-a 100 --json'],
  notes: {
    tr: 'Henüz bir makinede açılmamış disk hemen büyür. Açılmış diskte yeni boyut, disk yeni bir makinede ya da makinesi soğuk yeniden başlatılınca açıldığında uygulanır (o zamana kadar "bekleyen"); duraklatma / devam ettirme boyutu değiştirmez. Mevcut boyutu seçmek bekleyen büyütmeyi iptal eder. Yalnız diskin sahibi büyütebilir. Eski biçim "hb disk grow <boyut>" ana diskini büyütmeye devam eder (kullanımdan kalkıyor). İki argümanlı "hb disk grow <disk> <boyut>" biçimi CLI 0.8.0 ile gelir; yayındaki sürümde yalnız tek argümanlı biçim var.',
    en: 'A disk that never booted on a machine grows at once. Otherwise the new size is applied when the disk next boots on a new VM (a new machine, or a cold restart of its machine; "pending" until then); pause / resume keep the size. Choosing the current size cancels a pending grow. Only the disk owner can grow it. The old form "hb disk grow <size>" still grows your main disk (deprecated). The two-argument form "hb disk grow <disk> <size>" arrives with CLI 0.8.0; the published version only has the one-argument form.',
  },
  maxPositionals: 2,
  async run(ctx) {
    const [first, second] = ctx.args.positionals;
    if (first === undefined) throw cliError('MISSING_ARGUMENT', { name: '<disk>' });
    if (second === undefined) return runLegacyGrow(ctx, first);
    const sizeGib = sizeValue(second, 'size');
    const api = await ctx.services.api();
    const disk = await api.put(apiPath`/disks/${first}/size`, parseDisk, { body: { sizeGib } });
    const { lang } = ctx;
    const human =
      disk.pendingSizeGib === null
        ? lang === 'tr'
          ? `Disk boyutu: ${disk.name} ${disk.sizeGib} GB`
          : `Disk size: ${disk.name} ${disk.sizeGib} GB`
        : lang === 'tr'
          ? `Disk büyütülecek: ${disk.name} ${disk.sizeGib} GB → ${disk.pendingSizeGib} GB (disk yeni bir makinede ya da soğuk yeniden başlatmada açılınca)`
          : `Disk will grow: ${disk.name} ${disk.sizeGib} GB → ${disk.pendingSizeGib} GB (when it next boots on a new VM)`;
    ctx.out.result(human, disk.raw);
  },
};

const renameCommand: CommandSpec = {
  name: 'rename',
  aliases: ['mv'],
  summary: { tr: 'Diskin adını değiştirir', en: 'Rename a disk' },
  usage: 'disk rename <disk> <yeni-ad>',
  examples: ['hb disk rename proje-a proje-b'],
  notes: {
    tr: 'Diskin sahibi ya da takım kuruluşunun sahibi / yöneticisi yeniden adlandırabilir. Yeni ad kuruluşta benzersiz olmalı.',
    en: 'The disk owner, or an owner / admin of a team organization, can rename it. The new name must be unique in the organization.',
  },
  maxPositionals: 2,
  async run(ctx) {
    const ref = requireDiskArg(ctx);
    const name = requireNewName(ctx, 1, { tr: '<yeni-ad>', en: '<new-name>' });
    const api = await ctx.services.api();
    const disk = await api.request('PATCH', apiPath`/disks/${ref}`, parseDisk, { body: { name } });
    ctx.out.result(
      ctx.lang === 'tr' ? `Disk yeniden adlandırıldı: ${disk.name}` : `Disk renamed: ${disk.name}`,
      disk.raw,
    );
  },
};

const DELETE_CANCELLED: Localized = { tr: 'Silme iptal edildi.', en: 'Deletion cancelled.' };

/**
 * The exact disk name to send as `confirmName`, or null when the user cancelled. `--confirm <name>` (scripts)
 * and `--yes` skip the question; on a terminal the user types the name; otherwise CONFIRMATION_REQUIRED (exit 2).
 */
async function deleteConfirmation(ctx: CommandContext, disk: Disk): Promise<string | null> {
  const given = stringValue(ctx.args.values, 'confirm');
  if (given !== undefined) return given;
  if (booleanValue(ctx.args.values, 'yes')) return disk.exactName;
  if (!ctx.interactive) throw cliError('CONFIRMATION_REQUIRED');
  const tr = ctx.lang === 'tr';
  ctx.out.info(
    tr
      ? `"${disk.name}" diski ve içindeki tüm veri silinecek. Yedekler bir süre tutulur (destekten geri yüklenebilir); disk takılıyken alınan snapshot'lar kendi kopyalarını korur.`
      : `Disk "${disk.name}" and all its data will be deleted. Backups are kept for a while (support can restore them); snapshots taken while it was attached keep their copy.`,
  );
  const answer = await ctx.prompt.text(
    tr ? `Onaylamak için diskin adını yaz (${disk.name}):` : `Type the disk name to confirm (${disk.name}):`,
  );
  if (answer.trim() === '') return null;
  // The user types the printed name (control characters of a legacy name shown as spaces); the API gets the exact one.
  if (answer.trim() !== disk.name.trim()) {
    throw new CliError({
      code: 'DISK_CONFIRM_MISMATCH',
      exitCode: ExitCode.USAGE,
      message: {
        tr: `Yazılan ad diskin adıyla aynı değil ("${disk.name}"); hiçbir şey silinmedi.`,
        en: `The typed name does not match the disk name ("${disk.name}"); nothing was deleted.`,
      },
    });
  }
  return disk.exactName;
}

const removeCommand: CommandSpec = {
  name: 'rm',
  aliases: ['delete'],
  summary: {
    tr: 'Diski siler (adını yazarak onay ister; --confirm <ad> ya da --yes ile atlanır)',
    en: 'Delete a disk (asks you to type its name; --confirm <name> or --yes skips)',
  },
  usage: 'disk rm <disk> [--confirm <ad> | --yes]',
  examples: ['hb disk rm proje-a', 'hb disk rm proje-a --confirm proje-a', 'hb disk rm proje-a --yes --json'],
  notes: {
    tr: 'Takılı disk silinemez: önce makineyi sil. Silmeyle ücretlendirme durur ve ad boşa çıkar; sunucudaki kopya arka planda kaldırılır. API anahtarıyla silmek için anahtarda disks:read (disk önce okunur) ve açıkça disks:delete kapsamı olmalı.',
    en: 'An attached disk cannot be deleted: delete the machine first. Billing stops and the name is free at once; the copy on the server is removed in the background. With an API key the key needs disks:read (the disk is read first) and must list disks:delete explicitly.',
  },
  maxPositionals: 1,
  options: {
    confirm: {
      type: 'string',
      valueName: 'ad',
      description: {
        tr: 'Diskin tam adı (betikler için onay; yanlış ad DISK_CONFIRM_MISMATCH)',
        en: 'The exact disk name (confirmation for scripts; a wrong name is DISK_CONFIRM_MISMATCH)',
      },
    },
    yes: {
      type: 'boolean',
      short: 'y',
      description: {
        tr: 'Onay sorma (diskin adı onay olarak gönderilir)',
        en: 'Do not ask (the disk name is sent as the confirmation)',
      },
    },
  },
  async run(ctx) {
    const ref = requireDiskArg(ctx);
    const api = await ctx.services.api();
    const disk = await api.get(apiPath`/disks/${ref}`, parseDisk);
    if (disk.attachedMachine !== null) {
      throw new CliError({
        code: 'DISK_IN_USE',
        exitCode: ExitCode.INVALID_STATE,
        message: {
          tr: `"${disk.name}" diski "${disk.attachedMachine.name}" makinesine takılı; önce makineyi sil (hb rm ${disk.attachedMachine.name}).`,
          en: `Disk "${disk.name}" is attached to machine "${disk.attachedMachine.name}"; delete the machine first (hb rm ${disk.attachedMachine.name}).`,
        },
        details: { disk: disk.name, machine: disk.attachedMachine.name },
      });
    }
    const confirmName = await deleteConfirmation(ctx, disk);
    if (confirmName === null) {
      ctx.out.info(DELETE_CANCELLED[ctx.lang]);
      return ExitCode.OK;
    }
    const deleted = await api.delete(apiPath`/disks/${disk.id}`, parseDiskDeletion, { body: { confirmName } });
    const tr = ctx.lang === 'tr';
    if (!ctx.out.json) {
      if (deleted.snapshotCopies > 0) {
        ctx.out.info(
          tr
            ? `${deleted.snapshotCopies} snapshot bu diskin kopyasını içeriyor; onlar silinmedi.`
            : `${deleted.snapshotCopies} snapshot(s) hold a copy of this disk; they were not deleted.`,
        );
      }
      ctx.out.info(
        tr
          ? `Yedekler ${deleted.backupRetentionDays} gün tutulur; bu sürede destek geri yükleyebilir.`
          : `Backups are kept for ${deleted.backupRetentionDays} days; support can restore within them.`,
      );
    }
    ctx.out.result(tr ? `Disk silindi: ${deleted.name}` : `Disk deleted: ${deleted.name}`, deleted.raw);
    return ExitCode.OK;
  },
};

export const DISK_SUBCOMMANDS: readonly CommandSpec[] = [
  listCommand,
  showCommand,
  createCommand,
  growCommand,
  renameCommand,
  removeCommand,
];

export const diskCommand: CommandSpec = {
  name: 'disk',
  aliases: ['disks'],
  summary: {
    tr: 'Kalıcı diskler (ls, show, create, grow, rename, rm)',
    en: 'Persistent disks (ls, show, create, grow, rename, rm)',
  },
  usage: 'disk [<alt komut>] [seçenekler]',
  examples: ['hb disk', 'hb disk ls', 'hb disk create proje-a --size 50', 'hb create web --disk proje-a'],
  notes: {
    tr: 'Argümansız "hb disk" disklerini listeler; adlandırılmış diskler açık değilse eskisi gibi kalıcı diskinin boyutunu, seçenekleri ve 20 GB üstü fiyatı gösterir.',
    en: 'Without arguments "hb disk" lists your disks; where named disks are not available it shows your persistent disk size, the choices and the price above 20 GB as before.',
  },
  maxPositionals: 0,
  subcommands: DISK_SUBCOMMANDS,
  async run(ctx) {
    const api = await ctx.services.api();
    // A failing feature probe (e.g. a key with machines:read but not account:read: 403 on /me) must not hide the legacy
    // view the key could read before 0.8.0: fall back to it like the old-form grow does.
    if (await disksEnabled(api).catch(() => false)) {
      try {
        return await runList(ctx, api);
      } catch (error) {
        // A CI key from before named disks (account:read + machines:read, no disks:read) keeps the legacy view.
        if (!(error instanceof CliError && error.code === 'INSUFFICIENT_SCOPE')) throw error;
      }
    }
    const disk = await api.get(apiPath`/workspace`, parseWorkspaceDisk);
    ctx.out.result(renderWorkspace(disk, ctx.lang), disk.raw);
  },
};

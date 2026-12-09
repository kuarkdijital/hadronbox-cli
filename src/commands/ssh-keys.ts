import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { booleanValue, stringValue } from '../args/parse';
import { createSshKey, deleteSshKey, listSshKeys, type SshKey } from '../api/ssh';
import { CliError, cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { API_ERROR_MESSAGES } from '../errors/messages';
import { formatDateTime, renderTable } from '../format';
import { looksLikePrivateKey, parsePublicKeyLine, type PublicKeyLine } from '../ssh/openssh-key';
import { keyName } from './ssh-config';
import type { CommandContext, CommandSpec } from './types';

/** Up to 16 KiB per key line on the server; a .pub file is far smaller. */
const KEY_FILE_MAX_BYTES = 64 * 1024;

function expandHome(file: string, ctx: CommandContext): string {
  if (file === '~') return ctx.homedir;
  if (file.startsWith('~/') || (ctx.platform === 'win32' && file.startsWith('~\\'))) {
    const p = ctx.platform === 'win32' ? path.win32 : path.posix;
    return p.join(ctx.homedir, file.slice(2));
  }
  return file;
}

async function readKeyText(ctx: CommandContext, file: string): Promise<string> {
  if (file === '-') {
    if (ctx.stdinIsTTY) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<dosya>' : '<file>' });
    return ctx.readStdin();
  }
  const resolved = expandHome(file, ctx);
  let text: string;
  try {
    const bytes = await readFile(resolved);
    if (bytes.length > KEY_FILE_MAX_BYTES) throw cliError('SSH_KEY_FILE_INVALID');
    text = bytes.toString('utf8');
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw cliError('SSH_KEY_FILE_UNREADABLE', { path: resolved }, { cause: error });
  }
  return text;
}

/** The single public key line of a .pub file (blank and `#` lines ignored); a private key is refused unread. */
export function publicKeyFromText(text: string): PublicKeyLine {
  if (looksLikePrivateKey(text)) throw cliError('SSH_KEY_FILE_PRIVATE');
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  const [only, ...more] = lines;
  if (only === undefined || more.length > 0) throw cliError('SSH_KEY_FILE_INVALID');
  const parsed = parsePublicKeyLine(only);
  if (parsed === null) throw cliError('SSH_KEY_FILE_INVALID');
  return parsed;
}

function keyNotFound(ref: string): CliError {
  const message = API_ERROR_MESSAGES.SSH_KEY_NOT_FOUND;
  if (message === undefined) return cliError('INTERNAL');
  return new CliError({ code: 'SSH_KEY_NOT_FOUND', exitCode: ExitCode.NOT_FOUND, message, details: { key: ref } });
}

/** A key by id, exact name or fingerprint; a name shared by several keys must be given as the id. */
export function findKey(keys: readonly SshKey[], ref: string): SshKey {
  const byId = keys.find((k) => k.id === ref || k.fingerprintSha256 === ref);
  if (byId !== undefined) return byId;
  const byName = keys.filter((k) => k.name === ref);
  const [only, ...others] = byName;
  if (only === undefined) throw keyNotFound(ref);
  if (others.length > 0) {
    throw new CliError({
      code: 'AMBIGUOUS_SSH_KEY',
      exitCode: ExitCode.USAGE,
      message: {
        tr: `Bu adla birden fazla SSH anahtarı var: ${ref}. Kimliğiyle sil: ${byName.map((k) => k.id).join(', ')}`,
        en: `Several SSH keys have this name: ${ref}. Delete by id: ${byName.map((k) => k.id).join(', ')}`,
      },
      details: { ids: byName.map((k) => k.id) },
    });
  }
  return only;
}

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: { tr: 'Hesabındaki SSH açık anahtarlarını listeler', en: 'List the SSH public keys of your account' },
  usage: 'ssh-keys ls',
  examples: ['hb ssh-keys ls', 'hb ssh-keys ls --json'],
  maxPositionals: 0,
  async run(ctx) {
    const api = await ctx.services.api();
    const keys = await listSshKeys(api);
    const { lang } = ctx;
    const human =
      keys.length === 0
        ? lang === 'tr'
          ? 'SSH anahtarı yok. Eklemek için: hb ssh-config ya da hb ssh-keys add ~/.ssh/id_ed25519.pub'
          : 'No SSH keys. Add one: hb ssh-config or hb ssh-keys add ~/.ssh/id_ed25519.pub'
        : renderTable(
            lang === 'tr'
              ? ['KİMLİK', 'AD', 'TÜR', 'PARMAK İZİ', 'EKLENDİ']
              : ['ID', 'NAME', 'TYPE', 'FINGERPRINT', 'ADDED'],
            keys.map((k) => [k.id, k.name, k.keyType, k.fingerprintSha256, formatDateTime(k.createdAt, lang)]),
          );
    ctx.out.result(
      human,
      keys.map((k) => k.raw),
    );
  },
};

const addCommand: CommandSpec = {
  name: 'add',
  summary: {
    tr: 'SSH açık anahtarı ekler (.pub dosyası ya da stdin için -)',
    en: 'Add an SSH public key (a .pub file, or - for stdin)',
  },
  usage: 'ssh-keys add <dosya|-> [--name <ad>]',
  examples: [
    'hb ssh-keys add ~/.ssh/id_ed25519.pub',
    'hb ssh-keys add ~/.ssh/id_ed25519.pub --name laptop',
    'cat key.pub | hb ssh-keys add -',
  ],
  notes: {
    tr: 'Yalnız açık anahtar gönderilir; özel anahtar dosyası reddedilir. Anahtarın sonundaki yorum saklanmaz; ad verilmezse yorum ya da dosya adı kullanılır. Kabul edilen türler: ed25519, ecdsa, güvenlik anahtarı (sk-), en az 3072 bit RSA. En çok 10 anahtar. Anahtar kapsamı: machines:exec.',
    en: 'Only the public key is sent; a private key file is refused. The comment after the key is not stored; without --name the comment or the file name is used. Accepted types: ed25519, ecdsa, security keys (sk-), RSA of at least 3072 bits. At most 10 keys. Key scope: machines:exec.',
  },
  maxPositionals: 1,
  options: {
    name: {
      type: 'string',
      valueName: 'ad',
      description: { tr: 'Anahtarın adı (en çok 64 karakter)', en: 'Name of the key (at most 64 characters)' },
    },
  },
  async run(ctx) {
    const file = ctx.args.positionals[0];
    if (file === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<dosya>' : '<file>' });
    const nameFlag = stringValue(ctx.args.values, 'name');
    if (nameFlag !== undefined && (nameFlag.trim() === '' || nameFlag.length > 64)) {
      throw cliError('INVALID_OPTION_VALUE', { option: '--name', value: nameFlag, allowed: '1–64' });
    }
    const key = publicKeyFromText(await readKeyText(ctx, file));
    const name = keyName(nameFlag ?? key.comment ?? (file === '-' ? 'hb' : path.basename(file)));
    const api = await ctx.services.api();
    const created = await createSshKey(api, { name, publicKey: key.key });
    ctx.out.result(
      ctx.lang === 'tr'
        ? `SSH anahtarı eklendi: ${created.name} (${created.fingerprintSha256})`
        : `SSH key added: ${created.name} (${created.fingerprintSha256})`,
      created.raw,
    );
  },
};

const removeCommand: CommandSpec = {
  name: 'rm',
  aliases: ['delete'],
  summary: {
    tr: 'SSH anahtarını siler; açık bağlantılar kapanmaz',
    en: 'Delete an SSH key; open connections are not closed',
  },
  usage: 'ssh-keys rm <kimlik|ad|parmak izi> [--yes]',
  examples: ['hb ssh-keys rm laptop', 'hb ssh-keys rm laptop --yes'],
  notes: {
    tr: 'Anahtarla yeni SSH girişleri en geç 1 dakika içinde durur; açık bir bağlantı en geç 3 saat içinde kendiliğinden kapanır.',
    en: 'New SSH logins with the key stop within a minute at most; an open connection ends by itself within 3 hours at most.',
  },
  maxPositionals: 1,
  options: {
    yes: { type: 'boolean', short: 'y', description: { tr: 'Onay sorma', en: 'Do not ask for confirmation' } },
  },
  async run(ctx) {
    const ref = ctx.args.positionals[0];
    if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<kimlik>' : '<id>' });
    const api = await ctx.services.api();
    const key = findKey(await listSshKeys(api), ref);
    if (!booleanValue(ctx.args.values, 'yes')) {
      if (!ctx.interactive) throw cliError('CONFIRMATION_REQUIRED');
      const question =
        ctx.lang === 'tr'
          ? `"${key.name}" (${key.fingerprintSha256}) SSH anahtarı silinsin mi? Açık bağlantılar kapanmaz.`
          : `Delete SSH key "${key.name}" (${key.fingerprintSha256})? Open connections are not closed.`;
      if (!(await ctx.prompt.confirm(question, ctx.lang))) {
        ctx.out.info(ctx.lang === 'tr' ? 'Silme iptal edildi.' : 'Delete cancelled.');
        return;
      }
    }
    await deleteSshKey(api, key.id);
    ctx.out.result(ctx.lang === 'tr' ? `SSH anahtarı silindi: ${key.name}` : `SSH key deleted: ${key.name}`, {
      id: key.id,
      deleted: true,
    });
  },
};

export const SSH_KEYS_SUBCOMMANDS: readonly CommandSpec[] = [listCommand, addCommand, removeCommand];

export const sshKeysCommand: CommandSpec = {
  name: 'ssh-keys',
  aliases: ['ssh-key'],
  summary: { tr: 'SSH açık anahtarları (ls, add, rm)', en: 'SSH public keys (ls, add, rm)' },
  usage: 'ssh-keys <alt komut> [argüman] [seçenekler]',
  examples: ['hb ssh-keys ls', 'hb ssh-keys add ~/.ssh/id_ed25519.pub', 'hb ssh-keys rm laptop'],
  subcommands: SSH_KEYS_SUBCOMMANDS,
};

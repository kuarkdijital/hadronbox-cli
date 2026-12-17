import { booleanValue } from '../args/parse';
import {
  CLAUDE_PASTE_MAX,
  disconnectClaude,
  finishClaudeConnection,
  listConnections,
  startClaudeConnection,
  type Connection,
} from '../api/connections';
import { cliError } from '../errors/cli-error';
import { formatDateTime, renderTable } from '../format';
import type { Lang, Localized } from '../i18n';
import type { CommandContext, CommandSpec } from './types';

/**
 * Personal connections (`hb connect claude`, `hb connections`, `hb disconnect claude`). The Claude Code sign-in is
 * kept by hadronbox and handed to the caller's own private machines as a short-lived token; the pasted code is never
 * printed or logged.
 */

/** `<code>#<state>` as claude.ai shows it (the API checks it again). */
const PASTED_RE = /^[A-Za-z0-9._~+/=-]{1,1024}#[A-Za-z0-9._~-]{16,256}$/;

const STATUS_LABELS: Readonly<Record<string, Localized>> = {
  active: { tr: 'bağlı', en: 'connected' },
  needs_reauth: { tr: 'yeniden bağlanmalı', en: 'needs reconnecting' },
};

const PROVIDER_LABELS: Readonly<Record<string, string>> = { claude: 'Claude Code' };

function statusLabel(status: string, lang: Lang): string {
  return STATUS_LABELS[status]?.[lang] ?? status;
}

const WHO_GETS_IT: Localized = {
  tr: 'Yalnız senin özel makinelerin alır: kuruluşta başka üye ya da bekleyen davet varsa hiçbir makine almaz; ajan çalıştırmaları ve API anahtarıyla açılan makineler de almaz. Bir makinede /logout yaparsan o makine çıkar (yeniden açmak için ~/.claude/.hadronbox-optout dosyasını sil).',
  en: 'Only your own private machines get it: no machine does while the organization has other members or pending invitations; agent runs and machines created with an API key do not either. Running /logout in a machine opts that machine out (delete ~/.claude/.hadronbox-optout to opt back in).',
};

/** The pasted value, trimmed and checked locally (the whole paste, `#` included). */
export function normalizePastedCode(value: string): string {
  const code = value.trim();
  if (code.length > CLAUDE_PASTE_MAX || !PASTED_RE.test(code)) throw cliError('CLAUDE_CODE_MALFORMED');
  return code;
}

function connectedText(connection: Connection, lang: Lang): string {
  const account = connection.accountEmail ?? (lang === 'tr' ? 'hesap e-postası yok' : 'no account e-mail');
  return lang === 'tr'
    ? `Claude Code bağlandı: ${account}. Özel makinelerin girişi birkaç dakika içinde alır.`
    : `Claude Code connected: ${account}. Your private machines get the sign-in within a few minutes.`;
}

const connectClaudeCommand: CommandSpec = {
  name: 'claude',
  summary: {
    tr: 'Claude Code girişini bağlar; özel makinelerinde claude doğrudan açılır',
    en: 'Connect your Claude Code sign-in; claude opens signed in on your private machines',
  },
  usage: 'connect claude [--code-stdin]',
  examples: ['hb connect claude', 'hb connect claude --code-stdin < kod.txt'],
  notes: {
    tr: `Adresi tarayıcında aç, Claude hesabınla onayla ve claude.ai'nin gösterdiği kodu (# işareti dahil) yapıştır; kod 10 dakika geçerlidir ve ekrana yazılmaz. Etkileşimsiz çalışırken komut yalnız adresi yazar; kodu sonra --code-stdin ile stdin'den ver. ${WHO_GETS_IT.tr} Bu kuruluşta machines:exec yetkili bir API anahtarı makinedeki token'ı okuyabilir. Anahtar kapsamı: connections:write.`,
    en: `Open the URL in your browser, approve with your Claude account and paste the code claude.ai shows (including the # sign); the code is valid for 10 minutes and is not echoed. When not interactive the command only prints the URL; pass the code on stdin later with --code-stdin. ${WHO_GETS_IT.en} An API key with machines:exec in this organization can read the token in a machine. Key scope: connections:write.`,
  },
  maxPositionals: 0,
  options: {
    'code-stdin': {
      type: 'boolean',
      description: {
        tr: 'Sormadan, claude.ai’nin gösterdiği kodu stdin’den okur ve girişi bitirir (son başlatılan girişe ait)',
        en: 'Read the code claude.ai shows from stdin instead of asking, and finish the sign-in (the most recent start)',
      },
    },
  },
  async run(ctx) {
    const { lang } = ctx;
    const api = await ctx.services.api();
    if (booleanValue(ctx.args.values, 'code-stdin')) {
      if (ctx.stdinIsTTY) throw cliError('MISSING_ARGUMENT', { name: 'stdin' });
      const connection = await finishClaudeConnection(api, normalizePastedCode(await ctx.readStdin()));
      ctx.out.result(connectedText(connection, lang), connection.raw);
      return;
    }

    const start = await startClaudeConnection(api);
    const expires = formatDateTime(start.expiresAt, lang);
    if (!ctx.interactive) {
      ctx.out.result(
        lang === 'tr'
          ? `Bu adresi tarayıcında aç ve Claude hesabınla onayla:\n${start.authorizeUrl}\nSonra claude.ai'nin gösterdiği kodu ver (${expires} saatine kadar): hb connect claude --code-stdin < kod.txt`
          : `Open this URL in your browser and approve with your Claude account:\n${start.authorizeUrl}\nThen pass the code claude.ai shows (until ${expires}): hb connect claude --code-stdin < code.txt`,
        { authorizeUrl: start.authorizeUrl, expiresAt: start.expiresAt },
      );
      return;
    }

    ctx.out.info(
      lang === 'tr'
        ? `1. Bu adresi tarayıcında aç ve Claude hesabınla onayla:\n\n   ${start.authorizeUrl}\n\n2. claude.ai'nin gösterdiği kodu buraya yapıştır (${expires} saatine kadar geçerli; ekrana yazılmaz).`
        : `1. Open this URL in your browser and approve with your Claude account:\n\n   ${start.authorizeUrl}\n\n2. Paste the code claude.ai shows here (valid until ${expires}; it is not echoed).`,
    );
    const pasted = await ctx.prompt.secret(lang === 'tr' ? 'Kod:' : 'Code:');
    if (pasted.trim() === '') {
      ctx.out.info(lang === 'tr' ? 'Bağlantı iptal edildi.' : 'Connection cancelled.');
      return;
    }
    const connection = await finishClaudeConnection(api, normalizePastedCode(pasted));
    ctx.out.result(connectedText(connection, lang), connection.raw);
  },
};

const disconnectClaudeCommand: CommandSpec = {
  name: 'claude',
  summary: {
    tr: 'Claude Code girişini keser; makinelerdeki kimlik dosyası kaldırılır',
    en: 'Disconnect your Claude Code sign-in; the credentials file is removed from your machines',
  },
  usage: 'disconnect claude [--yes]',
  examples: ['hb disconnect claude', 'hb disconnect claude --yes'],
  notes: {
    tr: 'Saklanan giriş silinir ve çalışan makinelerinden kimlik dosyası kaldırılır; bir makineye verilmiş token kendi süresi dolana kadar (en çok ~8 saat) geçerli kalır. Anahtar kapsamı: connections:write.',
    en: 'The stored sign-in is deleted and the credentials file is removed from your running machines; a token a machine already holds stays valid until it expires (about 8 hours at most). Key scope: connections:write.',
  },
  maxPositionals: 0,
  options: {
    yes: { type: 'boolean', short: 'y', description: { tr: 'Onay sorma', en: 'Do not ask for confirmation' } },
  },
  async run(ctx) {
    const { lang } = ctx;
    if (!booleanValue(ctx.args.values, 'yes')) {
      if (!ctx.interactive) throw cliError('CONFIRMATION_REQUIRED');
      const question =
        lang === 'tr'
          ? 'Claude Code bağlantısı kesilsin mi? Makinelerinde claude yeniden giriş ister.'
          : 'Disconnect Claude Code? claude asks you to sign in again on your machines.';
      if (!(await ctx.prompt.confirm(question, lang))) {
        ctx.out.info(lang === 'tr' ? 'Bağlantı kesilmedi.' : 'Nothing was disconnected.');
        return;
      }
    }
    const api = await ctx.services.api();
    await disconnectClaude(api);
    ctx.out.result(lang === 'tr' ? 'Claude Code bağlantısı kesildi.' : 'Claude Code disconnected.', {
      provider: 'claude',
      disconnected: true,
    });
  },
};

export const connectCommand: CommandSpec = {
  name: 'connect',
  summary: { tr: 'Dış hesap bağlar (claude)', en: 'Connect an outside account (claude)' },
  usage: 'connect <sağlayıcı> [seçenekler]',
  examples: ['hb connect claude'],
  subcommands: [connectClaudeCommand],
};

export const disconnectCommand: CommandSpec = {
  name: 'disconnect',
  summary: { tr: 'Dış hesap bağlantısını keser (claude)', en: 'Disconnect an outside account (claude)' },
  usage: 'disconnect <sağlayıcı> [--yes]',
  examples: ['hb disconnect claude'],
  subcommands: [disconnectClaudeCommand],
};

export const connectionsCommand: CommandSpec = {
  name: 'connections',
  summary: {
    tr: 'Bu kuruluştaki kendi bağlantılarını listeler',
    en: 'List your own connections in this organization',
  },
  usage: 'connections',
  examples: ['hb connections', 'hb connections --json'],
  notes: {
    tr: '"yeniden bağlanmalı": sağlayıcı girişi yenilemeyi reddetti (parola değişimi, girişin kaldırılması); hb connect claude ile yeniden bağlan. Anahtar kapsamı: account:read.',
    en: '"needs reconnecting": the provider refused to renew the sign-in (password change, sign-in removed); connect again with hb connect claude. Key scope: account:read.',
  },
  maxPositionals: 0,
  async run(ctx) {
    const { lang } = ctx;
    const api = await ctx.services.api();
    const connections = await listConnections(api);
    const never = lang === 'tr' ? 'henüz yok' : 'not yet';
    const human =
      connections.length === 0
        ? lang === 'tr'
          ? 'Bağlantı yok. Claude Code girişini bağlamak için: hb connect claude'
          : 'No connections. Connect your Claude Code sign-in: hb connect claude'
        : renderTable(
            lang === 'tr'
              ? ['SAĞLAYICI', 'DURUM', 'HESAP', 'BAĞLANDI', 'SON YENİLEME']
              : ['PROVIDER', 'STATUS', 'ACCOUNT', 'CONNECTED', 'LAST REFRESH'],
            connections.map((c) => [
              PROVIDER_LABELS[c.provider] ?? c.provider,
              statusLabel(c.status, lang),
              c.accountEmail ?? '-',
              formatDateTime(c.connectedAt, lang),
              c.lastRefreshAt === null ? never : formatDateTime(c.lastRefreshAt, lang),
            ]),
          );
    const reauth = connections.some((c) => c.status === 'needs_reauth');
    ctx.out.result(
      human,
      connections.map((c) => c.raw),
    );
    if (reauth) {
      ctx.out.warn(
        lang === 'tr'
          ? 'Claude Code girişin yenilenemedi; makinelerin artık almıyor. Yeniden bağlan: hb connect claude'
          : 'Your Claude Code sign-in could not be renewed; your machines no longer get it. Connect again: hb connect claude',
      );
    }
  },
};

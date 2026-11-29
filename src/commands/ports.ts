import { stringValue } from '../args/parse';
import { parsePort, parsePorts, parsePreviewToken, type Port } from '../api/ports';
import { resolveMachine } from '../api/resolve-machine';
import { CliError, cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { API_ERROR_MESSAGES } from '../errors/messages';
import { formatDateTime, renderTable } from '../format';
import { apiPath, type ApiClient } from '../http/client';
import type { JsonObject } from '../json';
import type { CommandContext, CommandSpec } from './types';

const PREVIEW_TOKEN_HEADER = 'X-Hadronbox-Preview-Token';
const TTL_MIN = 60;
const TTL_MAX = 86_400;
const LABEL_MAX = 60;

function machineArg(ctx: CommandContext): string {
  const ref = ctx.args.positionals[0];
  if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<ad>' : '<name>' });
  return ref;
}

/** `<port>` argument: a whole number 1..65535. */
function portArg(ctx: CommandContext): number {
  const raw = ctx.args.positionals[1];
  if (raw === undefined) throw cliError('MISSING_ARGUMENT', { name: '<port>' });
  if (!/^\d{1,5}$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    throw cliError('INVALID_OPTION_VALUE', { option: '<port>', value: raw, allowed: '1–65535' });
  }
  return Number(raw);
}

async function listPorts(api: ApiClient, machineId: string): Promise<Port[]> {
  return api.get(apiPath`/sandboxes/${machineId}/ports`, parsePorts);
}

/** The preview port of the machine that forwards `port`; PORT_NOT_FOUND (exit 4) when it is not exposed. */
async function findPort(api: ApiClient, machineId: string, port: number): Promise<Port> {
  const found = (await listPorts(api, machineId)).find((p) => p.port === port);
  if (found !== undefined) return found;
  const message = API_ERROR_MESSAGES.PORT_NOT_FOUND;
  if (message === undefined) throw cliError('INTERNAL');
  throw new CliError({ code: 'PORT_NOT_FOUND', exitCode: ExitCode.NOT_FOUND, message, details: { port } });
}

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: { tr: 'Makinenin önizleme portlarını listeler', en: 'List the preview ports of a machine' },
  usage: 'ports ls <ad>',
  examples: ['hb ports ls web', 'hb ports ls web --json'],
  maxPositionals: 1,
  async run(ctx) {
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, machineArg(ctx));
    const ports = await listPorts(api, machine.id);
    const { lang } = ctx;
    const human =
      ports.length === 0
        ? lang === 'tr'
          ? 'Açık önizleme portu yok. Açmak için: hb ports expose <ad> <port>'
          : 'No preview ports are open. Open one: hb ports expose <name> <port>'
        : renderTable(
            lang === 'tr' ? ['PORT', 'ERİŞİM', 'ETİKET', 'ADRES'] : ['PORT', 'ACCESS', 'LABEL', 'URL'],
            ports.map((p) => [String(p.port), p.blocked ? `${p.access} (${lang === 'tr' ? 'engelli' : 'blocked'})` : p.access, p.label ?? '-', p.url]),
          );
    ctx.out.result(
      human,
      ports.map((p) => p.raw),
    );
  },
};

const exposeCommand: CommandSpec = {
  name: 'expose',
  aliases: ['open'],
  summary: {
    tr: 'Makine portunu özel önizleme adresinde açar; adresi stdout’a yazar',
    en: 'Expose a machine port at a private preview URL; prints the URL on stdout',
  },
  usage: 'ports expose <ad> <port> [--label <metin>]',
  examples: ['hb ports expose web 3000', 'hb ports expose web 5173 --label "vite"', 'URL=$(hb ports expose web 3000)'],
  notes: {
    tr: 'Adrese erişmek için panelden giriş yap veya erişim anahtarı al: hb ports token <ad> <port>',
    en: 'To reach the URL sign in through the panel or get an access token: hb ports token <name> <port>',
  },
  maxPositionals: 2,
  options: {
    label: {
      type: 'string',
      valueName: 'metin',
      description: {
        tr: `Port etiketi (en çok ${LABEL_MAX} karakter)`,
        en: `Port label (at most ${LABEL_MAX} characters)`,
      },
    },
  },
  async run(ctx) {
    const ref = machineArg(ctx);
    const port = portArg(ctx);
    const label = stringValue(ctx.args.values, 'label');
    if (label !== undefined && (label.length === 0 || label.length > LABEL_MAX)) {
      throw cliError('INVALID_OPTION_VALUE', { option: '--label', value: label, allowed: `1–${LABEL_MAX}` });
    }
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const body: JsonObject = { port };
    if (label !== undefined) body.label = label;
    const exposed = await api.post(apiPath`/sandboxes/${machine.id}/ports`, parsePort, { body });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr' ? `Port ${exposed.port} açıldı (özel önizleme).` : `Port ${exposed.port} exposed (private).`,
      );
    }
    ctx.out.result(exposed.url, exposed.raw);
  },
};

const removeCommand: CommandSpec = {
  name: 'rm',
  aliases: ['close', 'delete'],
  summary: {
    tr: 'Önizleme portunu kapatır; adresi hemen çalışmaz olur ve bir daha kullanılmaz',
    en: 'Remove a preview port; its URL stops working at once and is never reused',
  },
  usage: 'ports rm <ad> <port>',
  examples: ['hb ports rm web 3000'],
  maxPositionals: 2,
  async run(ctx) {
    const ref = machineArg(ctx);
    const port = portArg(ctx);
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const found = await findPort(api, machine.id, port);
    await api.delete(apiPath`/sandboxes/${machine.id}/ports/${found.id}`, () => undefined);
    ctx.out.result(ctx.lang === 'tr' ? `Port ${port} kapatıldı.` : `Port ${port} removed.`, {
      port,
      removed: true,
    });
  },
};

const tokenCommand: CommandSpec = {
  name: 'token',
  summary: {
    tr: 'Özel önizleme portu için erişim anahtarı üretir; anahtarı stdout’a yazar',
    en: 'Create an access token for a private preview port; prints the token on stdout',
  },
  usage: 'ports token <ad> <port> [--ttl <sn>]',
  examples: [
    'hb ports token web 3000',
    'hb ports token web 3000 --ttl 600',
    'curl -H "X-Hadronbox-Preview-Token: $(hb ports token web 3000)" "$URL"',
  ],
  notes: {
    tr: `Anahtarı ${PREVIEW_TOKEN_HEADER} başlığıyla gönder. Süre 60–86400 sn (varsayılan sunucuda); API anahtarının süresiyle sınırlanır. Anahtarı kimseyle paylaşma.`,
    en: `Send the token in the ${PREVIEW_TOKEN_HEADER} header. Lifetime 60–86400 s (server default); capped at the API key expiry. Do not share the token.`,
  },
  maxPositionals: 2,
  options: {
    ttl: {
      type: 'string',
      valueName: 'sn',
      description: {
        tr: `Anahtar ömrü saniye (${TTL_MIN}–${TTL_MAX})`,
        en: `Token lifetime in seconds (${TTL_MIN}–${TTL_MAX})`,
      },
    },
  },
  async run(ctx) {
    const ref = machineArg(ctx);
    const port = portArg(ctx);
    const ttlRaw = stringValue(ctx.args.values, 'ttl');
    if (ttlRaw !== undefined && (!/^\d{1,6}$/.test(ttlRaw) || Number(ttlRaw) < TTL_MIN || Number(ttlRaw) > TTL_MAX)) {
      throw cliError('INVALID_OPTION_VALUE', { option: '--ttl', value: ttlRaw, allowed: `${TTL_MIN}–${TTL_MAX}` });
    }
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const found = await findPort(api, machine.id, port);
    const token = await api.post(apiPath`/sandboxes/${machine.id}/ports/${found.id}/tokens`, parsePreviewToken, {
      body: ttlRaw === undefined ? {} : { ttlSeconds: Number(ttlRaw) },
    });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Anahtar ${formatDateTime(token.expiresAt, 'tr')} tarihine kadar geçerli. Başlık: ${PREVIEW_TOKEN_HEADER}`
          : `Token valid until ${formatDateTime(token.expiresAt, 'en')}. Header: ${PREVIEW_TOKEN_HEADER}`,
      );
    }
    ctx.out.result(token.token, token.raw);
  },
};

export const PORTS_SUBCOMMANDS: readonly CommandSpec[] = [listCommand, exposeCommand, removeCommand, tokenCommand];

export const portsCommand: CommandSpec = {
  name: 'ports',
  aliases: ['port'],
  summary: {
    tr: 'Önizleme portları (ls, expose, rm, token)',
    en: 'Preview ports (ls, expose, rm, token)',
  },
  usage: 'ports <alt komut> <ad> [port] [seçenekler]',
  examples: ['hb ports ls web', 'hb ports expose web 3000', 'hb ports token web 3000'],
  subcommands: PORTS_SUBCOMMANDS,
};

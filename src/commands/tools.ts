import { listValue } from '../args/parse';
import {
  MAX_TOOLS_PER_REQUEST,
  parseMachineTool,
  parseMachineTools,
  TOOL_ID_PATTERN,
  type MachineTool,
} from '../api/tools';
import { resolveMachine } from '../api/resolve-machine';
import { cliError } from '../errors/cli-error';
import { renderTable } from '../format';
import { apiPath } from '../http/client';
import type { Lang, Localized } from '../i18n';
import type { CommandContext, CommandSpec } from './types';

/** The `--tool <id>` option of `machines create` and `tools add` (repeatable). */
export const TOOL_OPTION = {
  type: 'string',
  valueName: 'araç',
  repeatable: true,
  description: {
    tr: 'Kurulacak araç (tekrarlanabilir; ör. --tool claude-code --tool node). Gereken araçlar otomatik eklenir, kurulum arka planda olur',
    en: 'Tool to install (repeatable; e.g. --tool claude-code --tool node). Required tools are added automatically; install runs in the background',
  },
} as const;

/**
 * Validates and de-duplicates tool ids (order kept). Shape only: the catalogue lives in the API, which answers
 * VALIDATION for an id it does not offer (the CLI carries no copy of the list that could go stale).
 */
export function toolIds(raw: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of raw) {
    if (!TOOL_ID_PATTERN.test(id)) {
      throw cliError('INVALID_OPTION_VALUE', { option: '--tool', value: id, allowed: 'a-z, 0-9, -' });
    }
    if (!out.includes(id)) out.push(id);
  }
  if (out.length > MAX_TOOLS_PER_REQUEST) {
    throw cliError('INVALID_OPTION_VALUE', {
      option: '--tool',
      value: String(out.length),
      allowed: `1–${MAX_TOOLS_PER_REQUEST}`,
    });
  }
  return out;
}

const STATE_LABEL: Readonly<Record<string, Localized>> = {
  pending: { tr: 'bekliyor', en: 'pending' },
  installing: { tr: 'kuruluyor', en: 'installing' },
  ready: { tr: 'hazır', en: 'ready' },
  failed: { tr: 'başarısız', en: 'failed' },
};

const STEP_LABEL: Readonly<Record<string, Localized>> = {
  download: { tr: 'indiriliyor', en: 'downloading' },
  verify: { tr: 'doğrulanıyor', en: 'verifying' },
  extract: { tr: 'açılıyor', en: 'extracting' },
  install: { tr: 'kuruluyor', en: 'installing' },
  finalize: { tr: 'son adımlar', en: 'finishing' },
};

function stateLabel(state: string, lang: Lang): string {
  return STATE_LABEL[state]?.[lang] ?? state;
}

/** Detail column: progress + step while installing, the version when ready, the error code when failed. */
function detail(tool: MachineTool, lang: Lang): string {
  if (tool.state === 'installing') {
    const step = tool.step === null ? undefined : STEP_LABEL[tool.step]?.[lang];
    return step === undefined ? `%${tool.progressPct}` : `%${tool.progressPct} · ${step}`;
  }
  if (tool.state === 'ready') return tool.version ?? '-';
  if (tool.state === 'failed') return tool.errorCode ?? '-';
  return '-';
}

export function renderTools(tools: readonly MachineTool[], lang: Lang): string {
  if (tools.length === 0) {
    return lang === 'tr'
      ? 'Makinede araç yok. Eklemek için: hb tools add <ad> <araç>'
      : 'The machine has no tools. Add one: hb tools add <name> <tool>';
  }
  return renderTable(
    lang === 'tr' ? ['ARAÇ', 'DURUM', 'AYRINTI'] : ['TOOL', 'STATE', 'DETAIL'],
    tools.map((t) => [t.id, stateLabel(t.state, lang), detail(t, lang)]),
  );
}

function machineArg(ctx: CommandContext): string {
  const ref = ctx.args.positionals[0];
  if (ref === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<ad>' : '<name>' });
  return ref;
}

const listCommand: CommandSpec = {
  name: 'ls',
  aliases: ['list'],
  summary: {
    tr: 'Makinenin araçlarını ve kurulum durumunu listeler',
    en: 'List the tools of a machine and their install state',
  },
  usage: 'tools ls <ad>',
  examples: ['hb tools ls web', 'hb tools ls web --json'],
  notes: {
    tr: 'Durumlar: bekliyor, kuruluyor (yüzde ve adım), hazır (sürüm), başarısız (hata kodu; yeniden dene: hb tools retry <ad> <araç>).',
    en: 'States: pending, installing (percent and step), ready (version), failed (error code; retry: hb tools retry <name> <tool>).',
  },
  maxPositionals: 1,
  async run(ctx) {
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, machineArg(ctx));
    const tools = await api.get(apiPath`/sandboxes/${machine.id}/tools`, parseMachineTools);
    ctx.out.result(
      renderTools(tools, ctx.lang),
      tools.map((t) => t.raw),
    );
  },
};

const addCommand: CommandSpec = {
  name: 'add',
  summary: {
    tr: 'Çalışan makineye araç ekler (arka planda kurulur)',
    en: 'Add tools to a running machine (installed in the background)',
  },
  usage: 'tools add <ad> <araç>... [--tool <araç>]',
  examples: ['hb tools add web claude-code', 'hb tools add web --tool codex --tool go'],
  notes: {
    tr: 'Makine çalışıyor olmalı (oluşturulurken eklenemez). Zaten kurulu araçlar olduğu gibi kalır. Durum: hb tools ls <ad>',
    en: 'The machine must be running (not while it is still being created). Tools already on the machine stay as they are. State: hb tools ls <name>',
  },
  options: { tool: TOOL_OPTION },
  async run(ctx) {
    const ref = machineArg(ctx);
    const ids = toolIds([...ctx.args.positionals.slice(1), ...listValue(ctx.args, 'tool')]);
    if (ids.length === 0) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<araç>' : '<tool>' });
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const tools = await api.post(apiPath`/sandboxes/${machine.id}/tools`, parseMachineTools, { body: { tools: ids } });
    if (!ctx.out.json) {
      ctx.out.info(
        ctx.lang === 'tr'
          ? `Araçlar arka planda kuruluyor; makineyi şimdi kullanabilirsin. Durum: hb tools ls ${machine.name}`
          : `Tools are installing in the background; you can use the machine now. State: hb tools ls ${machine.name}`,
      );
    }
    ctx.out.result(
      renderTools(tools, ctx.lang),
      tools.map((t) => t.raw),
    );
  },
};

const retryCommand: CommandSpec = {
  name: 'retry',
  summary: { tr: 'Başarısız bir aracın kurulumunu yeniden dener', en: 'Retry the install of a failed tool' },
  usage: 'tools retry <ad> <araç>',
  examples: ['hb tools retry web codex'],
  notes: {
    tr: 'Araç başına en çok 3 kurulum turu vardır; hak bitince bu komut TOOL_NOT_RETRYABLE (çıkış 6) verir.',
    en: 'A tool gets at most 3 install rounds; once they are used up this command answers TOOL_NOT_RETRYABLE (exit 6).',
  },
  maxPositionals: 2,
  async run(ctx) {
    const ref = machineArg(ctx);
    const toolId = ctx.args.positionals[1];
    if (toolId === undefined) throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<araç>' : '<tool>' });
    if (!TOOL_ID_PATTERN.test(toolId)) {
      throw cliError('INVALID_OPTION_VALUE', { option: '<araç>', value: toolId, allowed: 'a-z, 0-9, -' });
    }
    const api = await ctx.services.api();
    const machine = await resolveMachine(api, ref);
    const tool = await api.post(apiPath`/sandboxes/${machine.id}/tools/${toolId}/retry`, parseMachineTool);
    ctx.out.result(
      ctx.lang === 'tr' ? `Araç yeniden kuruluma alındı: ${tool.id}` : `Tool queued for install again: ${tool.id}`,
      tool.raw,
    );
  },
};

export const TOOLS_SUBCOMMANDS: readonly CommandSpec[] = [listCommand, addCommand, retryCommand];

export const toolsCommand: CommandSpec = {
  name: 'tools',
  aliases: ['tool'],
  summary: { tr: 'Makine araçları (ls, add, retry)', en: 'Machine tools (ls, add, retry)' },
  usage: 'tools <alt komut> <ad> [araç]',
  examples: ['hb tools ls web', 'hb tools add web claude-code', 'hb tools retry web codex'],
  subcommands: TOOLS_SUBCOMMANDS,
};

import { lstat, readFile, stat } from 'node:fs/promises';
import { booleanValue, stringValue } from '../args/parse';
import { parseMachine, type Machine } from '../api/machines';
import { resolveMachine } from '../api/resolve-machine';
import { createSshKey, getSshInfo, listSshKeys } from '../api/ssh';
import { DEFAULT_PROFILE } from '../config/config';
import { readPrivateFile, writePrivateFile } from '../config/secure-file';
import { CliError, cliError } from '../errors/cli-error';
import { ExitCode } from '../errors/exit-codes';
import { EDGE_UNAVAILABLE_SSH } from '../errors/messages';
import { renderTable } from '../format';
import type { ApiClient } from '../http/client';
import type { JsonObject } from '../json';
import {
  assertHostKey,
  assertSandboxId,
  hostAlias,
  InvalidSshValueError,
  machinesInConfig,
  parseKnownHosts,
  renderKnownHosts,
  renderSshConfig,
  sshPaths,
  UnquotablePathError,
  withHbInclude,
  type ConfigMachine,
  type KnownHost,
  type SshPaths,
} from '../ssh/config-file';
import { generateEd25519KeyPair, parsePublicKeyLine, type PublicKeyLine } from '../ssh/openssh-key';
import type { CommandContext, CommandSpec } from './types';

/** Machines `hb ssh-config` writes a Host block for when no --machine is given. */
const CONFIGURABLE_STATES = new Set(['running', 'paused', 'creating']);
const MAX_PAGES = 10;
const KEY_NAME_MAX = 64;

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/** 503 EDGE_UNAVAILABLE (feature ssh) built locally when GET …/ssh says `enabled: false`. */
export function sshDisabledError(): CliError {
  return new CliError({
    code: 'EDGE_UNAVAILABLE',
    exitCode: ExitCode.NETWORK,
    message: EDGE_UNAVAILABLE_SSH,
    details: { apiDetails: { feature: 'ssh' } },
  });
}

export interface LocalKey {
  readonly parsed: PublicKeyLine;
  readonly created: boolean;
}

/**
 * The CLI's own key pair (~/.hb/ssh/id_ed25519). Made once with Node's crypto in OpenSSH format (see
 * ssh/openssh-key.ts for why not ssh-keygen); an existing pair is reused and never overwritten.
 */
export async function ensureLocalKey(paths: SshPaths, comment: string): Promise<LocalKey> {
  const pub = await readOptional(paths.identityPub);
  if (pub !== null) {
    const parsed = parsePublicKeyLine(pub);
    if (parsed === null || !(await exists(paths.identity))) {
      throw cliError('SSH_LOCAL_KEY_INVALID', { path: paths.identityPub });
    }
    return { parsed, created: false };
  }
  if (await exists(paths.identity)) throw cliError('SSH_LOCAL_KEY_INVALID', { path: paths.identityPub });
  const pair = generateEd25519KeyPair(comment);
  await writePrivateFile(paths.identity, pair.privatePem);
  await writePrivateFile(paths.identityPub, pair.publicLine);
  const parsed = parsePublicKeyLine(pair.publicLine);
  if (parsed === null) throw cliError('INTERNAL');
  return { parsed, created: true };
}

/** A key name the API accepts: one line, no control characters, ≤ 64 characters. */
export function keyName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned === '' ? 'hb' : cleaned).slice(0, KEY_NAME_MAX).trim();
}

/** Registers the key with the API unless it is already there; true when it was added now. */
export async function ensureKeyRegistered(api: ApiClient, key: PublicKeyLine, hostname: string): Promise<boolean> {
  const keys = await listSshKeys(api);
  if (keys.some((k) => k.fingerprintSha256 === key.fingerprint)) return false;
  try {
    await createSshKey(api, { name: keyName(hostname === '' ? 'hb' : `hb (${hostname})`), publicKey: key.key });
    return true;
  } catch (error) {
    if (error instanceof CliError && error.code === 'SSH_KEY_DUPLICATE') return false;
    throw error;
  }
}

async function listConfigurableMachines(api: ApiClient): Promise<Machine[]> {
  const out: Machine[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await api.requestPage('/sandboxes', parseMachine, { query: { limit: 100, page } });
    out.push(...result.data.filter((m) => CONFIGURABLE_STATES.has(m.status)));
    if (page >= result.pagination.totalPages) break;
  }
  return out;
}

export interface HostEntry {
  readonly name: string;
  readonly host: string;
  readonly sandboxId: string;
  readonly fingerprintSha256: string;
}

export interface SetupResult {
  readonly paths: SshPaths;
  readonly key: LocalKey;
  readonly keyRegistered: boolean;
  readonly hosts: readonly HostEntry[];
  readonly skipped: readonly { name: string; code: string }[];
}

/** `--profile` for the ProxyCommand when this run's profile is not the one the config file selects by itself. */
async function proxyProfile(ctx: CommandContext): Promise<string | null> {
  const resolved = await ctx.services.config();
  const fileDefault = resolved.file.activeProfile ?? DEFAULT_PROFILE;
  return resolved.profile === fileDefault ? null : resolved.profile;
}

/**
 * Key, registration, pinned host keys and Host blocks. With `machine` only that machine is refreshed and the other
 * entries stay; without it the files are rewritten for every running, paused or starting machine.
 */
export async function refreshSshSetup(ctx: CommandContext, options: { machine?: Machine } = {}): Promise<SetupResult> {
  const self = ctx.ssh.self;
  if (self === null) throw cliError('SSH_SELF_PATH_UNKNOWN');
  const paths = sshPaths(ctx.homedir, ctx.platform);
  const api = await ctx.services.api();
  const machines = options.machine === undefined ? await listConfigurableMachines(api) : [options.machine];
  if (machines.length === 0) throw cliError('SSH_NO_MACHINES');

  const hosts: HostEntry[] = [];
  const skipped: { name: string; code: string }[] = [];
  const pinned: KnownHost[] = [];
  for (const machine of machines) {
    let info;
    try {
      info = await getSshInfo(api, machine.id);
    } catch (error) {
      // A machine deleted meanwhile is skipped; anything else (SSH off, auth, network) stops the run.
      if (options.machine === undefined && error instanceof CliError && error.exitCode === ExitCode.NOT_FOUND) {
        skipped.push({ name: machine.name, code: error.code });
        continue;
      }
      throw error;
    }
    if (!info.enabled || info.hostKey === null) throw sshDisabledError();
    // Review L7: name, id and host key go into ssh_config / known_hosts unquoted — strict patterns, nothing written.
    let key: string;
    let host: string;
    try {
      assertSandboxId(machine.id);
      host = hostAlias(machine.name);
      key = assertHostKey(info.hostKey.publicKey);
    } catch (error) {
      if (error instanceof InvalidSshValueError) throw cliError('SSH_INVALID_SERVER_VALUE', { field: error.field });
      throw error;
    }
    pinned.push({ sandboxId: machine.id, key });
    hosts.push({
      name: machine.name,
      host,
      sandboxId: machine.id,
      fingerprintSha256: info.hostKey.fingerprintSha256,
    });
  }

  const key = await ensureLocalKey(paths, keyName(ctx.ssh.hostname === '' ? 'hb' : `hb@${ctx.ssh.hostname}`));
  const keyRegistered = await ensureKeyRegistered(api, key.parsed, ctx.ssh.hostname);

  const warn = (message: { tr: string; en: string }) => ctx.out.warn(message[ctx.lang]);
  const refreshed = new Set(hosts.map((h) => h.sandboxId));
  let knownHosts = pinned;
  let configMachines: ConfigMachine[] = hosts.map((h) => ({ sandboxId: h.sandboxId, name: h.name }));
  if (options.machine !== undefined) {
    const oldKnown = (await readPrivateFile(paths.knownHosts, 'config', warn)) ?? '';
    knownHosts = [...parseKnownHosts(oldKnown).filter((e) => !refreshed.has(e.sandboxId)), ...pinned];
    const oldConfig = (await readPrivateFile(paths.config, 'config', warn)) ?? '';
    const names = new Set(hosts.map((h) => h.name));
    configMachines = [
      ...machinesInConfig(oldConfig).filter((m) => !refreshed.has(m.sandboxId) && !names.has(m.name)),
      ...configMachines,
    ];
  }
  let config: string;
  try {
    config = renderSshConfig({
      machines: configMachines,
      self,
      paths,
      platform: ctx.platform,
      profile: await proxyProfile(ctx),
    });
  } catch (error) {
    if (error instanceof UnquotablePathError) throw cliError('SSH_PATH_UNSUPPORTED', { path: error.value });
    throw error;
  }
  await writePrivateFile(paths.knownHosts, renderKnownHosts(knownHosts), warn);
  await writePrivateFile(paths.config, config, warn);
  return { paths, key, keyRegistered, hosts, skipped };
}

/** Warnings about settings an editor will not see (it starts ssh without this shell's environment). */
async function environmentWarnings(ctx: CommandContext): Promise<void> {
  const resolved = await ctx.services.config();
  const auth = await ctx.services.auth();
  if (auth.source === 'env') {
    ctx.out.warn(
      ctx.lang === 'tr'
        ? 'API anahtarı HADRONBOX_API_KEY ortam değişkeninden geliyor; editörler bu değişkeni görmeyebilir. Kalıcı giriş için: hb login'
        : 'The API key comes from HADRONBOX_API_KEY; editors may not see that variable. For a stored login run: hb login',
    );
  }
  if (resolved.apiUrlSource === 'env') {
    ctx.out.warn(
      ctx.lang === 'tr'
        ? 'API adresi HADRONBOX_API_URL ortam değişkeninden geliyor; editörler bu değişkeni görmeyebilir. Kalıcı yapmak için: hb config set apiUrl <adres>'
        : 'The API URL comes from HADRONBOX_API_URL; editors may not see that variable. To keep it: hb config set apiUrl <url>',
    );
  }
  const script = ctx.ssh.self?.script ?? '';
  if (/[\\/]_npx[\\/]/.test(script)) {
    ctx.out.warn(
      ctx.lang === 'tr'
        ? 'hb, npx’in geçici önbelleğinden çalışıyor; önbellek silinince editör bağlantısı bozulur. Kalıcı kurulum: npm i -g hadronbox, sonra hb ssh-config'
        : 'hb runs from npx’s temporary cache; the editor connection breaks once the cache is cleared. Install it for good: npm i -g hadronbox, then hb ssh-config',
    );
  }
}

type IncludeState = 'present' | 'added' | 'declined' | 'symlink' | 'not-requested';

/** `--write`: one `Include` line at the top of ~/.ssh/config, with consent; nothing else is touched. */
async function writeInclude(ctx: CommandContext, paths: SshPaths, requested: boolean): Promise<IncludeState> {
  let info;
  try {
    info = await lstat(paths.userConfig);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
    info = null;
  }
  if (info?.isSymbolicLink() === true) return requested ? 'symlink' : 'not-requested';
  const current = info === null ? '' : await readFile(paths.userConfig, 'utf8');
  const next = withHbInclude(current, paths.includeArg);
  if (next === null) return 'present';
  if (!requested) return 'not-requested';
  if (!booleanValue(ctx.args.values, 'yes')) {
    if (!ctx.interactive) throw cliError('CONFIRMATION_REQUIRED');
    const question =
      ctx.lang === 'tr'
        ? `${paths.userConfig} dosyasının başına "Include ${paths.includeArg}" satırı eklensin mi? Başka satıra dokunulmaz.`
        : `Add the line "Include ${paths.includeArg}" at the top of ${paths.userConfig}? No other line changes.`;
    if (!(await ctx.prompt.confirm(question, ctx.lang))) return 'declined';
  }
  await writePrivateFile(paths.userConfig, next, (message) => ctx.out.warn(message[ctx.lang]));
  return 'added';
}

export const sshConfigCommand: CommandSpec = {
  name: 'ssh-config',
  summary: {
    tr: 'VS Code, Cursor ve JetBrains için SSH ayarlarını hazırlar (anahtar, host anahtarları, Host blokları)',
    en: 'Prepare SSH settings for VS Code, Cursor and JetBrains (key, host keys, Host blocks)',
  },
  usage: 'ssh-config [--machine <ad>] [--write] [--yes]',
  examples: ['hb ssh-config', 'hb ssh-config --write', 'hb ssh-config --machine web'],
  notes: {
    tr: 'Anahtar yoksa ~/.hb/ssh/id_ed25519 oluşturur ve hesabına ekler; makinelerin host anahtarlarını ~/.hb/ssh/known_hosts dosyasına sabitler ve her makine için ~/.hb/ssh/config içine "Host hb-<ad>" bloğu yazar. --write, ~/.ssh/config başına onayınla tek bir "Include ~/.hb/ssh/config" satırı ekler; böylece editörler hb-<ad> adlarını görür. Yeni makineden sonra yeniden çalıştır. Anahtar kapsamı: machines:exec.',
    en: 'Creates ~/.hb/ssh/id_ed25519 if there is no key and adds it to your account; pins the machine host keys in ~/.hb/ssh/known_hosts and writes a "Host hb-<name>" block per machine into ~/.hb/ssh/config. --write adds one "Include ~/.hb/ssh/config" line at the top of ~/.ssh/config after you confirm, so editors list the hb-<name> hosts. Run it again after creating a machine. Key scope: machines:exec.',
  },
  maxPositionals: 0,
  options: {
    machine: {
      type: 'string',
      valueName: 'ad',
      description: {
        tr: 'Yalnız bu makineyi ekle ya da yenile (diğer kayıtlar kalır)',
        en: 'Add or refresh only this machine (other entries stay)',
      },
    },
    write: {
      type: 'boolean',
      description: {
        tr: '~/.ssh/config başına tek "Include" satırı ekle (onay sorar)',
        en: 'Add one "Include" line at the top of ~/.ssh/config (asks first)',
      },
    },
    yes: { type: 'boolean', short: 'y', description: { tr: 'Onay sorma', en: 'Do not ask for confirmation' } },
  },
  async run(ctx) {
    const ref = stringValue(ctx.args.values, 'machine');
    const api = await ctx.services.api();
    const machine = ref === undefined ? undefined : await resolveMachine(api, ref);
    await environmentWarnings(ctx);
    const setup = await refreshSshSetup(ctx, machine === undefined ? {} : { machine });
    const include = await writeInclude(ctx, setup.paths, booleanValue(ctx.args.values, 'write'));
    const { lang } = ctx;

    for (const skip of setup.skipped) {
      ctx.out.warn(lang === 'tr' ? `${skip.name} atlandı (${skip.code}).` : `${skip.name} skipped (${skip.code}).`);
    }
    const usable = include === 'present' || include === 'added';
    const first = setup.hosts[0]?.host ?? 'hb-<ad>';
    const keyLine =
      lang === 'tr'
        ? `SSH anahtarı: ${setup.key.parsed.fingerprint}${setup.key.created ? ' (yeni oluşturuldu)' : ''}${setup.keyRegistered ? ', hesabına eklendi' : ''}`
        : `SSH key: ${setup.key.parsed.fingerprint}${setup.key.created ? ' (new)' : ''}${setup.keyRegistered ? ', added to your account' : ''}`;
    const includeLine: Record<IncludeState, string> =
      lang === 'tr'
        ? {
            present: `~/.ssh/config zaten ${setup.paths.includeArg} dosyasını içeriyor.`,
            added: `~/.ssh/config başına "Include ${setup.paths.includeArg}" eklendi.`,
            declined: `~/.ssh/config değiştirilmedi.`,
            symlink: `~/.ssh/config bir sembolik bağlantı; değiştirilmedi. En üste kendin ekle: Include ${setup.paths.includeArg}`,
            'not-requested': `Editörlerin bu makineleri listelemesi için: hb ssh-config --write`,
          }
        : {
            present: `~/.ssh/config already includes ${setup.paths.includeArg}.`,
            added: `Added "Include ${setup.paths.includeArg}" at the top of ~/.ssh/config.`,
            declined: `~/.ssh/config was not changed.`,
            symlink: `~/.ssh/config is a symbolic link; not changed. Add this at its top yourself: Include ${setup.paths.includeArg}`,
            'not-requested': `To let editors list these machines: hb ssh-config --write`,
          };
    const connect = usable ? `ssh ${first}` : `ssh -F ${setup.paths.config} ${first}`;
    const human = [
      keyLine,
      '',
      renderTable(
        lang === 'tr' ? ['HOST', 'MAKİNE', 'HOST ANAHTARI'] : ['HOST', 'MACHINE', 'HOST KEY'],
        setup.hosts.map((h) => [h.host, h.name, h.fingerprintSha256]),
      ),
      '',
      lang === 'tr' ? `Yapılandırma: ${setup.paths.config}` : `Config: ${setup.paths.config}`,
      includeLine[include],
      lang === 'tr'
        ? `Bağlan: ${connect}  ·  hb ssh ${setup.hosts[0]?.name ?? '<ad>'}`
        : `Connect: ${connect}  ·  hb ssh ${setup.hosts[0]?.name ?? '<name>'}`,
      lang === 'tr'
        ? `VS Code / Cursor: "Remote-SSH: Connect to Host…" → ${first}  ·  JetBrains Gateway: SSH bağlantısı → ${first}`
        : `VS Code / Cursor: "Remote-SSH: Connect to Host…" → ${first}  ·  JetBrains Gateway: SSH connection → ${first}`,
    ].join('\n');
    const json: JsonObject = {
      configFile: setup.paths.config,
      knownHostsFile: setup.paths.knownHosts,
      identityFile: setup.paths.identity,
      key: {
        fingerprintSha256: setup.key.parsed.fingerprint,
        created: setup.key.created,
        registered: setup.keyRegistered,
      },
      include,
      hosts: setup.hosts.map((h) => ({
        host: h.host,
        name: h.name,
        sandboxId: h.sandboxId,
        hostKeyFingerprintSha256: h.fingerprintSha256,
      })),
      skipped: setup.skipped.map((s) => ({ name: s.name, code: s.code })),
    };
    ctx.out.result(human, json);
  },
};

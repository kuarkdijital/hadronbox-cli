import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { booleanValue } from '../args/parse';
import { downloadFile, isDirectoryError, MAX_TRANSFER_BYTES, runRemote, uploadFile, WORKSPACE_DIR } from '../api/files';
import { MACHINE_NAME_PATTERN, SANDBOX_ID_PATTERN, type Machine } from '../api/machines';
import { resolveMachine } from '../api/resolve-machine';
import { CliError, cliError } from '../errors/cli-error';
import type { ApiClient } from '../http/client';
import { isRecord } from '../json';
import type { Lang } from '../i18n';
import type { CommandContext, CommandSpec } from './types';

const LIMIT_MB = MAX_TRANSFER_BYTES / (1024 * 1024);
/** Remote tar runs (archive / extract / clean-up) get this long. */
const REMOTE_TAR_TIMEOUT_MS = 5 * 60_000;
/** Exit code of the archive command when the source is not a directory (same as the API's file scripts). */
const REMOTE_NOT_A_DIRECTORY = 45;
/** Extraction prints nothing on stdout; anything there is bounded all the same. */
const TAR_OUTPUT_LIMIT = 1024 * 1024;

/** `<machine>:<path>` — a machine name (2–40 chars, so a Windows drive `C:` never matches) or a `sbx_…` id. */
const REMOTE_SPEC = /^([a-z0-9][a-z0-9-]{1,39}|sbx_[0-9a-f-]{36}):(.*)$/s;

export interface RemoteSpec {
  readonly ref: string;
  /** Path relative to /workspace (`''` = /workspace itself). */
  readonly path: string;
  /** The user wrote a trailing `/` (or nothing): the target is a directory, the file keeps its name. */
  readonly isDirHint: boolean;
}

/** Parses `web:src/a.txt` / `web:/workspace/a.txt` / `web:`; null for a local path (`./a:b` is local). */
export function parseRemoteSpec(arg: string): RemoteSpec | null {
  if (arg.startsWith('./') || arg.startsWith('/') || arg.startsWith('../')) return null;
  const match = REMOTE_SPEC.exec(arg);
  if (match === null) return null;
  const ref = match[1] as string;
  if (!MACHINE_NAME_PATTERN.test(ref) && !SANDBOX_ID_PATTERN.test(ref)) return null;
  const raw = match[2] as string;
  return { ref, path: workspaceRelative(raw), isDirHint: raw === '' || raw.endsWith('/') };
}

/**
 * Machine path → relative to /workspace (what the API takes). `/workspace/x` and `x` are the same; `.` and an
 * empty path are /workspace. `~` and any other absolute path are refused here (the API would answer 400 anyway).
 */
export function workspaceRelative(raw: string): string {
  let value = raw.trim();
  // `~` is the user's home, not /workspace: refused like any other path outside the workspace.
  if (value === '~' || value.startsWith('~/')) throw cliError('CP_REMOTE_PATH_OUTSIDE_WORKSPACE', { path: raw });
  if (value === WORKSPACE_DIR || value === `${WORKSPACE_DIR}/`) value = '';
  else if (value.startsWith(`${WORKSPACE_DIR}/`)) value = value.slice(WORKSPACE_DIR.length + 1);
  else if (value.startsWith('/') && value !== '/') throw cliError('CP_REMOTE_PATH_OUTSIDE_WORKSPACE', { path: raw });
  else if (value === '/') value = '';
  const normalized = path.posix.normalize(value === '' ? '.' : value).replace(/\/+$/, '');
  if (normalized === '..' || normalized.startsWith('../')) {
    throw cliError('CP_REMOTE_PATH_OUTSIDE_WORKSPACE', { path: raw });
  }
  return normalized === '.' ? '' : normalized;
}

function remoteJoin(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`;
}

function remoteDisplay(machine: Machine, rel: string): string {
  return `${machine.name}:${rel === '' ? WORKSPACE_DIR : `${WORKSPACE_DIR}/${rel}`}`;
}

/** POSIX single-quote quoting for the remote helper commands. */
function q(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function tempName(): string {
  return `.hb-cp-${randomBytes(6).toString('hex')}.tgz`;
}

function formatSize(bytes: number, lang: Lang): string {
  const locale = lang === 'tr' ? 'tr-TR' : 'en-US';
  const fmt = (value: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${fmt(bytes / 1024)} KB`;
  return `${fmt(bytes / (1024 * 1024))} MB`;
}

function sizeMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/** The API's 413 (or a response above our own cap). */
function isTooLarge(error: unknown): error is CliError {
  return error instanceof CliError && (error.httpStatus === 413 || error.code === 'RESPONSE_TOO_LARGE');
}

/** The limit the API applied (`details.limitBytes` of its 413: a machine on a host not yet upgraded has 8 MB), else ours. */
function limitMbOf(error: CliError): number {
  const api = isRecord(error.details) ? error.details.apiDetails : undefined;
  const bytes = isRecord(api) ? api.limitBytes : undefined;
  return typeof bytes === 'number' && bytes > 0 ? Math.floor(bytes / (1024 * 1024)) : LIMIT_MB;
}

async function localStat(file: string): Promise<{ isDir: boolean; size: number } | null> {
  try {
    const info = await stat(file);
    return { isDir: info.isDirectory(), size: info.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Writes next to the target, then renames over it: an interrupted copy never leaves a half file under the name. */
async function writeLocalAtomic(target: string, bytes: Uint8Array): Promise<void> {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.hb-cp-${randomBytes(4).toString('hex')}`);
  try {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(temp, bytes);
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw cliError(
      'CP_LOCAL_WRITE_FAILED',
      { path: target, reason: (error as NodeJS.ErrnoException).code ?? 'error' },
      { cause: error },
    );
  }
}

/** Runs the local `tar`; collects stdout up to `limit` bytes (CP_ARCHIVE_TOO_LARGE above). */
function localTar(args: readonly string[], input: Uint8Array | null, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', args, { stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = '';
    let tooLarge = false;
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        child.kill();
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf8');
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'ENOENT'
          ? cliError('CP_TAR_UNAVAILABLE')
          : cliError('CP_TAR_FAILED', { side: 'local', detail: error.message }),
      );
    });
    child.once('close', (code) => {
      if (tooLarge) reject(cliError('CP_ARCHIVE_TOO_LARGE', { limit: LIMIT_MB }));
      else if (code !== 0)
        reject(cliError('CP_TAR_FAILED', { side: 'local', detail: firstLine(stderr) || `exit ${code}` }));
      else resolve(Buffer.concat(chunks, size));
    });
    if (input !== null) child.stdin?.end(input);
  });
}

function firstLine(text: string): string {
  return text.trim().split('\n', 1)[0]?.slice(0, 300) ?? '';
}

interface CopyResult {
  readonly direction: 'upload' | 'download';
  readonly local: string;
  readonly remote: string;
  readonly bytes: number;
  readonly recursive: boolean;
}

async function uploadOne(
  api: ApiClient,
  machine: Machine,
  local: string,
  size: number,
  remote: RemoteSpec,
): Promise<CopyResult> {
  if (size > MAX_TRANSFER_BYTES) throw cliError('CP_FILE_TOO_LARGE', { limit: LIMIT_MB, size: sizeMb(size) });
  const bytes = await readFile(local);
  const name = path.basename(local);
  let target = remote.isDirHint ? remoteJoin(remote.path, name) : remote.path;
  try {
    await uploadFile(api, machine.id, target, bytes);
  } catch (error) {
    if (isTooLarge(error)) throw cliError('CP_FILE_TOO_LARGE', { limit: limitMbOf(error), size: sizeMb(size) });
    // `hb cp a.txt web:src` where src is a directory: copy into it, like cp.
    if (remote.isDirHint || !isDirectoryError(error)) throw error;
    target = remoteJoin(remote.path, name);
    await uploadFile(api, machine.id, target, bytes);
  }
  return { direction: 'upload', local, remote: remoteDisplay(machine, target), bytes: bytes.length, recursive: false };
}

async function uploadDir(api: ApiClient, machine: Machine, local: string, remote: RemoteSpec): Promise<CopyResult> {
  const archive = await localTar(['-czf', '-', '-C', local, '.'], null, MAX_TRANSFER_BYTES);
  const temp = tempName();
  try {
    await uploadFile(api, machine.id, temp, archive);
  } catch (error) {
    if (isTooLarge(error)) throw cliError('CP_ARCHIVE_TOO_LARGE', { limit: limitMbOf(error) });
    throw error;
  }
  const base = path.basename(path.resolve(local));
  const dest = remote.path === '' ? '.' : remote.path;
  // Like cp -r: an existing directory receives the source directory, a new path becomes its copy. The archive is
  // removed whatever happens (trap).
  const command =
    `t=${q(temp)}; trap 'rm -f -- "$t"' EXIT; ` +
    `if [ -d ${q(dest)} ]; then d=${q(remoteJoin(remote.path, base))}; else d=${q(dest)}; fi; ` +
    `mkdir -p -- "$d" && tar -xzf "$t" -C "$d" --no-same-owner && printf '%s' "$d"`;
  const result = await runRemote(api, machine.id, command, REMOTE_TAR_TIMEOUT_MS);
  if (result.exitCode !== 0) {
    throw cliError('CP_TAR_FAILED', {
      side: machine.name,
      detail: firstLine(result.stderr) || `exit ${result.exitCode ?? '-'}`,
    });
  }
  // The command prints where it extracted (relative to /workspace); fall back to the rule if it printed nothing.
  const printed = result.stdout.trim();
  const target = printed !== '' ? printed.replace(/^\.\//, '') : remote.path === '' ? base : remote.path;
  return { direction: 'upload', local, remote: remoteDisplay(machine, target), bytes: archive.length, recursive: true };
}

async function downloadOne(api: ApiClient, machine: Machine, remote: RemoteSpec, local: string): Promise<CopyResult> {
  if (remote.path === '') throw cliError('CP_IS_DIRECTORY', { path: remoteDisplay(machine, '') });
  let bytes: Uint8Array;
  try {
    bytes = await downloadFile(api, machine.id, remote.path);
  } catch (error) {
    if (isDirectoryError(error)) throw cliError('CP_IS_DIRECTORY', { path: remoteDisplay(machine, remote.path) });
    if (isTooLarge(error)) {
      const limit = limitMbOf(error);
      throw cliError('CP_FILE_TOO_LARGE', { limit, size: `>${limit}` });
    }
    throw error;
  }
  const existing = await localStat(local);
  const intoDir = existing?.isDir === true || /[\\/]$/.test(local);
  const target = intoDir ? path.join(local, path.posix.basename(remote.path)) : local;
  await writeLocalAtomic(target, bytes);
  return {
    direction: 'download',
    local: target,
    remote: remoteDisplay(machine, remote.path),
    bytes: bytes.length,
    recursive: false,
  };
}

async function downloadDir(api: ApiClient, machine: Machine, remote: RemoteSpec, local: string): Promise<CopyResult> {
  const temp = tempName();
  const source = remote.path === '' ? '.' : remote.path;
  const archiveCommand =
    `s=${q(source)}; if [ ! -d "$s" ]; then exit ${REMOTE_NOT_A_DIRECTORY}; fi; ` +
    `tar -czf ${q(temp)} --exclude=${q(temp)} -C "$s" .`;
  let archive: Uint8Array;
  try {
    const result = await runRemote(api, machine.id, archiveCommand, REMOTE_TAR_TIMEOUT_MS);
    if (result.exitCode === REMOTE_NOT_A_DIRECTORY) {
      throw cliError('CP_NOT_A_DIRECTORY', { path: remoteDisplay(machine, remote.path) });
    }
    // GNU tar exits 1 when a file changed while it was read: the archive is complete apart from that file.
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      throw cliError('CP_TAR_FAILED', {
        side: machine.name,
        detail: firstLine(result.stderr) || `exit ${result.exitCode ?? '-'}`,
      });
    }
    try {
      archive = await downloadFile(api, machine.id, temp);
    } catch (error) {
      if (isTooLarge(error)) throw cliError('CP_ARCHIVE_TOO_LARGE', { limit: limitMbOf(error) });
      throw error;
    }
  } finally {
    await runRemote(api, machine.id, `rm -f -- ${q(temp)}`, 30_000).catch(() => undefined);
  }
  const existing = await localStat(local);
  const base = remote.path === '' ? machine.name : path.posix.basename(remote.path);
  if (existing !== null && !existing.isDir) throw cliError('CP_NOT_A_DIRECTORY', { path: local });
  const target = existing?.isDir === true ? path.join(local, base) : local;
  try {
    await mkdir(target, { recursive: true });
  } catch (error) {
    throw cliError('CP_LOCAL_WRITE_FAILED', { path: target, reason: (error as NodeJS.ErrnoException).code ?? 'error' });
  }
  // Local tar refuses absolute and `..` member names by default, so the archive cannot write outside `target`.
  await localTar(['-xzf', '-', '-C', target], archive, TAR_OUTPUT_LIMIT);
  return {
    direction: 'download',
    local: target,
    remote: remoteDisplay(machine, remote.path),
    bytes: archive.length,
    recursive: true,
  };
}

export const cpCommand: CommandSpec = {
  name: 'cp',
  summary: {
    tr: 'Bilgisayarınla makine arasında dosya (-r ile dizin) kopyalar',
    en: 'Copy a file (a directory with -r) between this computer and a machine',
  },
  usage: 'cp [-r] <kaynak> <hedef>',
  examples: [
    'hb cp ./main.py web:src/',
    'hb cp web:/workspace/out/report.pdf ./',
    'hb cp -r ./proje web:',
    'hb cp -r web:dist ./dist',
  ],
  notes: {
    tr: `Taraflardan biri <makine>:<yol> biçiminde olmalı; makine yolu /workspace içindedir (göreli ya da /workspace/ ile başlayan). Dosya başına sınır ${LIMIT_MB} MB; -r dizini sıkıştırıp tek parça taşır (sıkıştırılmış hâli ${LIMIT_MB} MB'a kadar) ve bilgisayarında tar ister. Makine çalışıyor olmalı (duraklatılmışsa önce hb resume). Var olan dosyanın üzerine yazılır. Anahtar kapsamı: machines:exec.`,
    en: `One side must be <machine>:<path>; the machine path is inside /workspace (relative, or starting with /workspace/). Limit ${LIMIT_MB} MB per file; -r compresses the directory and moves it in one piece (up to ${LIMIT_MB} MB compressed) and needs tar on this computer. The machine must be running (resume a paused one first). Existing files are overwritten. Key scope: machines:exec.`,
  },
  options: {
    recursive: {
      type: 'boolean',
      short: 'r',
      description: { tr: 'Dizini içeriğiyle kopyala', en: 'Copy a directory with its contents' },
    },
  },
  maxPositionals: 2,
  async run(ctx: CommandContext) {
    const [source, target] = ctx.args.positionals;
    if (source === undefined || target === undefined) {
      throw cliError('MISSING_ARGUMENT', { name: ctx.lang === 'tr' ? '<kaynak> <hedef>' : '<source> <target>' });
    }
    const recursive = booleanValue(ctx.args.values, 'recursive');
    const remoteSource = parseRemoteSpec(source);
    const remoteTarget = parseRemoteSpec(target);
    if ((remoteSource === null) === (remoteTarget === null)) throw cliError('CP_NEEDS_ONE_REMOTE');

    // Local checks first: a typo must not cost an API call.
    const localInfo = remoteTarget !== null ? await localStat(source) : null;
    if (remoteTarget !== null) {
      if (localInfo === null) throw cliError('CP_LOCAL_NOT_FOUND', { path: source });
      if (localInfo.isDir && !recursive) throw cliError('CP_IS_DIRECTORY', { path: source });
      if (!localInfo.isDir && recursive) throw cliError('CP_NOT_A_DIRECTORY', { path: source });
    }

    const api = await ctx.services.api();
    const remote = (remoteSource ?? remoteTarget) as RemoteSpec;
    const machine = await resolveMachine(api, remote.ref);
    if (machine.status !== 'running') {
      throw cliError('CP_MACHINE_NOT_RUNNING', { name: machine.name, status: machine.status });
    }

    let result: CopyResult;
    if (remoteTarget !== null && localInfo !== null) {
      result = localInfo.isDir
        ? await uploadDir(api, machine, source, remoteTarget)
        : await uploadOne(api, machine, source, localInfo.size, remoteTarget);
    } else {
      const from = remoteSource as RemoteSpec;
      result = recursive
        ? await downloadDir(api, machine, from, target)
        : await downloadOne(api, machine, from, target);
    }

    const [from, to] = result.direction === 'upload' ? [result.local, result.remote] : [result.remote, result.local];
    ctx.out.result(
      ctx.lang === 'tr'
        ? `Kopyalandı: ${from} → ${to} (${formatSize(result.bytes, ctx.lang)}${result.recursive ? ', sıkıştırılmış' : ''})`
        : `Copied: ${from} → ${to} (${formatSize(result.bytes, ctx.lang)}${result.recursive ? ', compressed' : ''})`,
      {
        direction: result.direction,
        machine: machine.name,
        remotePath: result.remote.slice(machine.name.length + 1),
        localPath: result.local,
        bytes: result.bytes,
        recursive: result.recursive,
      },
    );
  },
};

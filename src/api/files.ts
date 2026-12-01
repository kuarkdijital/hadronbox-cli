import { CliError, cliError } from '../errors/cli-error';
import { apiPath, type ApiClient } from '../http/client';
import { isRecord } from '../json';
import { num, obj, str } from './fields';
import { parseExecStarted, readEvents, SSE_DATA_ENCODING_HEADER, streamEncoding } from './exec';

/**
 * Largest file `GET|PUT /sandboxes/:id/files/raw` moves: 100 MB (API SANDBOX_FILE_TRANSFER_MAX_BYTES, host agent
 * ≥ 0.2.0, streamed). A machine on a host not yet upgraded still has 8 MB; the API's 413 says which limit applied
 * (`details.limitBytes`). `hb cp -r` moves one compressed archive, so the limit applies to the archive.
 */
export const MAX_TRANSFER_BYTES = 100 * 1024 * 1024;
/** One transfer, a little above the API's own whole-transfer bound (SANDBOX_FILE_TRANSFER_TIMEOUT_SECONDS, 600 s). */
export const TRANSFER_TIMEOUT_MS = 11 * 60_000;
/** Workspace directory of a machine: API file paths are relative to it, and exec runs there. */
export const WORKSPACE_DIR = '/workspace';

export interface FileWritten {
  readonly path: string;
  readonly bytesWritten: number;
}

function parseFileWritten(value: unknown): FileWritten {
  const record = obj(value, 'file');
  return { path: str(record, 'path'), bytesWritten: num(record, 'bytesWritten') };
}

/** The API's 400 for a directory target (`details.reason = is_directory`). */
export function isDirectoryError(error: unknown): boolean {
  if (!(error instanceof CliError) || error.httpStatus !== 400) return false;
  const details = error.details;
  const api = isRecord(details) ? details.apiDetails : undefined;
  return isRecord(api) && api.reason === 'is_directory';
}

/** `PUT /sandboxes/:id/files/raw?path=` — replaces the file atomically, creates parent directories. */
export function uploadFile(
  api: ApiClient,
  sandboxId: string,
  path: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<FileWritten> {
  return api.put(apiPath`/sandboxes/${sandboxId}/files/raw`, parseFileWritten, {
    query: { path },
    rawBody: bytes,
    timeoutMs: TRANSFER_TIMEOUT_MS,
  });
}

/** `GET /sandboxes/:id/files/raw?path=` — the file's bytes. */
export function downloadFile(api: ApiClient, sandboxId: string, path: string): Promise<Uint8Array> {
  return api.download(apiPath`/sandboxes/${sandboxId}/files/raw`, {
    query: { path },
    limit: MAX_TRANSFER_BYTES,
    timeoutMs: TRANSFER_TIMEOUT_MS,
  });
}

export interface RemoteResult {
  readonly exitCode: number | null;
  /** Start of stdout and stderr (helper commands print little). */
  readonly stdout: string;
  readonly stderr: string;
}

const STDERR_KEEP = 2000;

/**
 * Runs a helper command in the machine (`hb cp -r`: tar) and waits for it: exec + the output stream. Only the start
 * of stderr is kept. A stream that ends without an exit event is EXEC_STREAM_LOST.
 */
export async function runRemote(
  api: ApiClient,
  sandboxId: string,
  command: string,
  timeoutMs: number,
): Promise<RemoteResult> {
  const started = await api.post(apiPath`/sandboxes/${sandboxId}/exec`, parseExecStarted, {
    body: { command, timeoutMs },
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs + 10_000);
  let stdout = '';
  let stderr = '';
  try {
    const response = await api.openStream(apiPath`/sandboxes/${sandboxId}/executions/${started.executionId}/output`, {
      signal: controller.signal,
      headers: { [SSE_DATA_ENCODING_HEADER]: 'json' },
    });
    for await (const event of readEvents(response.body, streamEncoding(response))) {
      if (event.type === 'stdout' && stdout.length < STDERR_KEEP) stdout += event.data;
      else if (event.type === 'stderr' && stderr.length < STDERR_KEEP) stderr += event.data;
      else if (event.type === 'exit') {
        const code = Number(event.data);
        return { exitCode: event.data.trim() !== '' && Number.isInteger(code) ? code : null, stdout, stderr };
      } else if (event.type === 'error') break;
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw cliError('EXEC_STREAM_LOST', undefined, { cause: error });
  } finally {
    clearTimeout(timer);
  }
  throw cliError('EXEC_STREAM_LOST');
}

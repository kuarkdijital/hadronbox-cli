import { bool, obj, str } from './fields';

/** `POST /sandboxes/:id/exec` answer: the execution to stream. */
export interface ExecStarted {
  readonly executionId: string;
}

export function parseExecStarted(value: unknown): ExecStarted {
  return { executionId: str(obj(value, 'exec'), 'executionId') };
}

/** `POST /sandboxes/:id/executions/:executionId/cancel` answer (`cancelled: false` = it had already ended). */
export interface ExecCancelled {
  readonly cancelled: boolean;
}

export function parseExecCancelled(value: unknown): ExecCancelled {
  return { cancelled: bool(obj(value, 'cancel'), 'cancelled', false) };
}

/**
 * Request header (and the answer's confirmation) for exact output: every `data` line is a JSON string. APIs that do
 * not know it ignore the request header and do not confirm it; the CLI then falls back to the old `escaped` form.
 */
export const SSE_DATA_ENCODING_HEADER = 'x-sse-data-encoding';

/** How `data:` lines are encoded: `json` (exact) or the old `escaped` form (line breaks as the two characters `\n`). */
export type SseDataEncoding = 'escaped' | 'json';

/** The encoding the API confirmed for an opened output stream. */
export function streamEncoding(response: Pick<Response, 'headers'>): SseDataEncoding {
  return response.headers.get(SSE_DATA_ENCODING_HEADER)?.trim().toLowerCase() === 'json' ? 'json' : 'escaped';
}

export interface ExecEvent {
  readonly type: string;
  readonly data: string;
}

function decodeData(raw: string, encoding: SseDataEncoding): string {
  if (encoding === 'escaped') {
    // Old form: only line breaks are escaped, so a literal "\n" in the output also turns into a line break.
    return raw.replace(/\\n/g, '\n');
  }
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : raw;
  } catch {
    return raw;
  }
}

/**
 * Parses a `text/event-stream` body into events (`event:` + `data:` lines, blank line ends an event; `:` comment
 * lines such as the `: ping` heartbeat are ignored). `data` is decoded per `encoding` (see streamEncoding).
 */
export async function* readEvents(
  body: ReadableStream<Uint8Array> | null,
  encoding: SseDataEncoding = 'escaped',
): AsyncGenerator<ExecEvent> {
  if (body === null) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let type = 'message';
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line === '') {
          if (data.length > 0) yield { type, data: decodeData(data.join('\n'), encoding) };
          type = 'message';
          data = [];
        } else if (line.startsWith('event:')) {
          type = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
        }
        newline = buffer.indexOf('\n');
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

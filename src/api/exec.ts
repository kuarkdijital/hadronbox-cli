import { obj, str } from './fields';

/** `POST /sandboxes/:id/exec` answer: the execution to stream. */
export interface ExecStarted {
  readonly executionId: string;
}

export function parseExecStarted(value: unknown): ExecStarted {
  return { executionId: str(obj(value, 'exec'), 'executionId') };
}

export interface ExecEvent {
  readonly type: string;
  readonly data: string;
}

/**
 * Parses a `text/event-stream` body into events (`event:` + `data:` lines, blank line ends an event; `:` comment
 * lines such as the `: ping` heartbeat are ignored). The API escapes line breaks inside `data` as the two characters
 * `\n`; they are turned back into line breaks here.
 */
export async function* readEvents(body: ReadableStream<Uint8Array> | null): AsyncGenerator<ExecEvent> {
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
          if (data.length > 0) yield { type, data: data.join('\n').replace(/\\n/g, '\n') };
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

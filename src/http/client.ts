import { CliError, cliError } from '../errors/cli-error';
import { mapApiError } from '../errors/api-error-map';
import { isRecord, type JsonValue } from '../json';
import { USER_AGENT } from '../version';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type QueryValue = string | number | boolean | undefined;

export const DEFAULT_TIMEOUT_MS = 30_000;
/** Upper bound for a buffered JSON response; the panel API never sends more (lists are paginated). */
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/**
 * Builds an API path with every interpolated value encoded as one path segment:
 * apiPath`/sandboxes/${name}/exec`. Empty, "." and ".." values are rejected (INVALID_PATH_SEGMENT, exit 2), so a
 * machine name like `../api-keys` can never retarget a request (with the user's key) to another endpoint.
 */
export function apiPath(strings: TemplateStringsArray, ...values: readonly (string | number)[]): string {
  let result = strings[0] ?? '';
  values.forEach((value, index) => {
    const text = String(value);
    if (text === '' || text === '.' || text === '..') {
      throw cliError('INVALID_PATH_SEGMENT', { value: text });
    }
    result += encodeURIComponent(text) + (strings[index + 1] ?? '');
  });
  return result;
}

function hasDotSegment(path: string): boolean {
  const pathname = path.split(/[?#]/, 1)[0] ?? '';
  return pathname.split('/').some((segment) => {
    const decoded = segment.replace(/%2e/gi, '.');
    return decoded === '.' || decoded === '..';
  });
}

export interface ApiClientOptions {
  /** Normalized base URL (config.normalizeApiUrl). */
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly fetch?: FetchLike;
  readonly userAgent?: string;
  /** Debug sink: method, path, status and duration only — never headers or bodies. */
  readonly onDebug?: (line: string) => void;
}

export interface RequestOptions {
  readonly query?: Readonly<Record<string, QueryValue>>;
  readonly body?: JsonValue;
  /** Raw request body sent as application/octet-stream (file upload, `hb cp`); excludes `body`. */
  readonly rawBody?: Uint8Array<ArrayBuffer>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface Pagination {
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly totalPages: number;
}

export interface Page<T> {
  readonly data: readonly T[];
  readonly pagination: Pagination;
  /** Top-level siblings of data/pagination (e.g. `quota` on GET /sandboxes), unvalidated. */
  readonly extra: Readonly<Record<string, unknown>>;
}

/** Validates/narrows an unknown JSON value; throw (any Error) when the shape is wrong. */
export type Parser<T> = (value: unknown) => T;

export interface RawResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

function isPagination(value: unknown): value is Pagination {
  return (
    isRecord(value) &&
    typeof value.page === 'number' &&
    typeof value.limit === 'number' &&
    typeof value.total === 'number' &&
    typeof value.totalPages === 'number'
  );
}

function networkCode(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string') return cause.code;
  return undefined;
}

/** Reads the body as UTF-8 and aborts once it exceeds `limit` bytes (RESPONSE_TOO_LARGE). */
async function readBounded(response: Response, limit: number): Promise<string> {
  return new TextDecoder().decode(await readBoundedBytes(response, limit));
}

/** Reads the body as bytes and aborts once it exceeds `limit` bytes (RESPONSE_TOO_LARGE). */
async function readBoundedBytes(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(response.headers.get('content-length'));
  const tooLarge = () => cliError('RESPONSE_TOO_LARGE', { limit: Math.round(limit / (1024 * 1024)) });
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Thin panel API client on the global `fetch` (Node ≥ 20, no dependency):
 * - per-request timeout (default 30 s) → TIMEOUT (exit 7); caller abort → INTERRUPTED (exit 130),
 * - no retries by default (commands that are safe to repeat opt in explicitly later, e.g. for 429),
 * - redirects are not followed (the API key must never be replayed to another origin) → UNEXPECTED_RESPONSE,
 * - success envelope `{ data, meta }` / `{ data, pagination, meta }` is unwrapped,
 * - error bodies `{ statusCode, error, code, message }` are mapped by mapApiError.
 */
export class ApiClient {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(private readonly options: ApiClientOptions) {
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.userAgent = options.userAgent ?? USER_AGENT;
  }

  get hasApiKey(): boolean {
    return this.options.apiKey !== undefined;
  }

  url(path: string, query?: Readonly<Record<string, QueryValue>>): string {
    if (!path.startsWith('/')) throw new Error(`API path must start with "/": ${path}`);
    if (hasDotSegment(path)) throw new Error(`API path must not contain "." or ".." segments: ${path}`);
    const url = new URL(`${this.options.baseUrl}${path}`);
    if (query !== undefined) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  /** `data` of the success envelope, validated by `parse`. */
  async request<T>(method: HttpMethod, path: string, parse: Parser<T>, options: RequestOptions = {}): Promise<T> {
    const response = await this.send(method, path, options);
    const data = isRecord(response.body) && 'data' in response.body ? response.body.data : response.body;
    return this.parseOrThrow(parse, data, response.status);
  }

  /** A paginated list (`{ data: [...], pagination }`), each item validated by `parseItem`. */
  async requestPage<T>(path: string, parseItem: Parser<T>, options: RequestOptions = {}): Promise<Page<T>> {
    const response = await this.send('GET', path, options);
    const body = response.body;
    if (!isRecord(body) || !Array.isArray(body.data) || !isPagination(body.pagination)) {
      throw cliError('UNEXPECTED_RESPONSE', { status: response.status });
    }
    const items = body.data;
    const data = items.map((item) => this.parseOrThrow(parseItem, item, response.status));
    const { data: _data, pagination: _pagination, meta: _meta, ...extra } = body;
    return { data, pagination: body.pagination, extra };
  }

  get<T>(path: string, parse: Parser<T>, options?: RequestOptions): Promise<T> {
    return this.request('GET', path, parse, options);
  }

  post<T>(path: string, parse: Parser<T>, options?: RequestOptions): Promise<T> {
    return this.request('POST', path, parse, options);
  }

  delete<T>(path: string, parse: Parser<T>, options?: RequestOptions): Promise<T> {
    return this.request('DELETE', path, parse, options);
  }

  put<T>(path: string, parse: Parser<T>, options?: RequestOptions): Promise<T> {
    return this.request('PUT', path, parse, options);
  }

  /**
   * GET of a raw `application/octet-stream` answer (file download, `hb cp`). The timeout covers the whole answer, the
   * body is read up to `limit` bytes (RESPONSE_TOO_LARGE above). Non-2xx answers are mapped like any other error.
   */
  async download(
    path: string,
    options: { query?: Readonly<Record<string, QueryValue>>; limit: number; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<Uint8Array<ArrayBuffer>> {
    const url = this.url(path, options.query);
    const headers: Record<string, string> = { accept: 'application/octet-stream', 'user-agent': this.userAgent };
    if (this.options.apiKey !== undefined) headers.authorization = `Bearer ${this.options.apiKey}`;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onCallerAbort = () => controller.abort();
    if (options.signal?.aborted) controller.abort();
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    const started = Date.now();
    this.options.onDebug?.(`→ GET ${path} (download)`);
    try {
      let response: Response;
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        response = await this.fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: controller.signal });
        bytes = await readBoundedBytes(response, response.ok ? options.limit : MAX_RESPONSE_BYTES);
      } catch (error) {
        throw this.transportError(error, timedOut, timeoutMs, url);
      }
      this.options.onDebug?.(`← ${response.status} GET ${path} (${Date.now() - started} ms)`);
      if (response.status >= 200 && response.status < 300) return bytes;
      if (response.status >= 300 && response.status < 400) {
        throw cliError('UNEXPECTED_RESPONSE', { status: response.status });
      }
      throw mapApiError({
        status: response.status,
        body: this.parseJson(new TextDecoder().decode(bytes), response.headers.get('content-type')),
        retryAfter: response.headers.get('retry-after'),
      });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /** Low-level call: returns status + parsed JSON body for 2xx, throws a mapped CliError otherwise. */
  async send(method: HttpMethod, path: string, options: RequestOptions = {}): Promise<RawResponse> {
    const url = this.url(path, options.query);
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': this.userAgent,
    };
    if (this.options.apiKey !== undefined) headers.authorization = `Bearer ${this.options.apiKey}`;
    let body: string | Uint8Array<ArrayBuffer> | undefined;
    if (options.rawBody !== undefined) {
      headers['content-type'] = 'application/octet-stream';
      body = options.rawBody;
    } else if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onCallerAbort = () => controller.abort();
    if (options.signal?.aborted) controller.abort();
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });

    const started = Date.now();
    this.options.onDebug?.(`→ ${method} ${path}`);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url, { method, headers, body, redirect: 'manual', signal: controller.signal });
      } catch (error) {
        throw this.transportError(error, timedOut, timeoutMs, url);
      }
      let text: string;
      try {
        text = await readBounded(response, MAX_RESPONSE_BYTES);
      } catch (error) {
        throw this.transportError(error, timedOut, timeoutMs, url);
      }
      this.options.onDebug?.(`← ${response.status} ${method} ${path} (${Date.now() - started} ms)`);

      const parsed = this.parseJson(text, response.headers.get('content-type'));
      if (response.status >= 200 && response.status < 300) {
        if (parsed === undefined && text.trim() !== '') {
          throw cliError('UNEXPECTED_RESPONSE', { status: response.status });
        }
        return { status: response.status, headers: response.headers, body: parsed ?? null };
      }
      if (response.status >= 300 && response.status < 400) {
        throw cliError('UNEXPECTED_RESPONSE', { status: response.status });
      }
      throw mapApiError({ status: response.status, body: parsed, retryAfter: response.headers.get('retry-after') });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /**
   * Opens a long-lived `text/event-stream` GET (exec output). The timeout covers only the wait for the response
   * headers; reading the body is bounded by the caller through `options.signal`. A non-2xx answer is mapped like any
   * other error. The caller must read or cancel the returned body.
   */
  async openStream(
    path: string,
    options: { signal?: AbortSignal; timeoutMs?: number; headers?: Readonly<Record<string, string>> } = {},
  ): Promise<Response> {
    const url = this.url(path);
    const headers: Record<string, string> = {
      ...options.headers,
      accept: 'text/event-stream',
      'user-agent': this.userAgent,
    };
    if (this.options.apiKey !== undefined) headers.authorization = `Bearer ${this.options.apiKey}`;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    if (options.signal?.aborted) controller.abort();
    options.signal?.addEventListener('abort', () => controller.abort(), { once: true });

    this.options.onDebug?.(`→ GET ${path} (stream)`);
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: controller.signal });
    } catch (error) {
      throw this.transportError(error, timedOut, timeoutMs, url);
    } finally {
      clearTimeout(timer);
    }
    this.options.onDebug?.(`← ${response.status} GET ${path} (stream)`);
    if (response.status >= 200 && response.status < 300) return response;
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw cliError('UNEXPECTED_RESPONSE', { status: response.status });
    }
    let text: string;
    try {
      text = await readBounded(response, MAX_RESPONSE_BYTES);
    } catch (error) {
      throw this.transportError(error, false, timeoutMs, url);
    }
    throw mapApiError({
      status: response.status,
      body: this.parseJson(text, response.headers.get('content-type')),
      retryAfter: response.headers.get('retry-after'),
    });
  }

  private parseJson(text: string, contentType: string | null): unknown {
    if (text.trim() === '') return undefined;
    const looksJson = contentType === null || /\bjson\b/i.test(contentType);
    if (!looksJson) return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  }

  private parseOrThrow<T>(parse: Parser<T>, value: unknown, status: number): T {
    try {
      return parse(value);
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw cliError('UNEXPECTED_RESPONSE', { status }, { cause: error });
    }
  }

  private transportError(error: unknown, timedOut: boolean, timeoutMs: number, url: string): CliError {
    if (error instanceof CliError) return error;
    if (timedOut) {
      return cliError('TIMEOUT', { seconds: Math.round(timeoutMs / 1000) }, { cause: error });
    }
    if (error instanceof Error && error.name === 'AbortError') {
      return cliError('INTERRUPTED', undefined, { cause: error });
    }
    const code = networkCode(error);
    return cliError(
      'NETWORK_ERROR',
      { host: new URL(url).host },
      code === undefined ? { cause: error } : { cause: error, details: { cause: code } },
    );
  }
}

import { describe, expect, it } from 'vitest';
import { parseTerminalTicket, terminalTerm } from '../src/api/terminal';
import { outcomeResult } from '../src/commands/sh';
import type { FetchLike } from '../src/http/client';
import type { SocketFactory, SocketLike, TerminalIO } from '../src/terminal/io';
import {
  backoffDelay,
  closeAction,
  decodeAgentFrame,
  encodeAck,
  encodeDataFrames,
  encodeResize,
  encodeResume,
  FrameType,
  safeTerminalWsUrl,
  termSubprotocols,
  type TerminalSize,
} from '../src/terminal/protocol';
import { fakeMachine, toResponse } from './fake-api';
import { TEST_KEY, jsonResponse, runCli, type RunResult } from './helpers';

const machine = fakeMachine({ name: 'web' });
const TICKET = 'T'.repeat(43);
const TICKET2 = 'U'.repeat(43);
const RESUME_TOKEN = 'R'.repeat(43);
const SESSION = 'trm_1';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function frame(type: number, payload: Uint8Array | string = new Uint8Array()): Uint8Array {
  const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const out = new Uint8Array(1 + bytes.length);
  out[0] = type;
  out.set(bytes, 1);
  return out;
}

const hello = (outOffset = 0) =>
  frame(
    FrameType.Hello,
    JSON.stringify({ sessionId: SESSION, resumeToken: RESUME_TOKEN, outOffset, user: 'user', hostname: 'web' }),
  );
const exitFrame = (code: number | null, signal: string | null = null) =>
  frame(FrameType.Exit, JSON.stringify({ code, signal }));

// ------------------------------------------------------------------------------------------------ fakes

class FakeSocket implements SocketLike {
  binaryType = 'blob';
  readyState = 0;
  sent: Uint8Array[] = [];
  closedWith: number | undefined;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}
  send(data: Uint8Array): void {
    this.sent.push(data.slice());
  }
  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(message: Uint8Array): void {
    const copy = message.slice();
    this.onmessage?.({ data: copy.buffer });
  }
  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  types(): number[] {
    return this.sent.map((m) => m[0] as number);
  }
}

class FakeTerminal implements TerminalIO {
  stdinIsTTY = true;
  current: TerminalSize | null = { cols: 120, rows: 40 };
  raw: boolean[] = [];
  out: Uint8Array[] = [];
  private input: ((chunk: Uint8Array) => void) | null = null;
  private resizeListener: (() => void) | null = null;
  private signalListener: ((s: 'SIGTERM' | 'SIGHUP') => void) | null = null;
  inputStopped = false;
  size(): TerminalSize | null {
    return this.current;
  }
  setRawMode(on: boolean): void {
    this.raw.push(on);
  }
  onInput(listener: (chunk: Uint8Array) => void): () => void {
    this.input = listener;
    return () => {
      this.input = null;
      this.inputStopped = true;
    };
  }
  onResize(listener: () => void): () => void {
    this.resizeListener = listener;
    return () => {
      this.resizeListener = null;
    };
  }
  onSignal(listener: (s: 'SIGTERM' | 'SIGHUP') => void): () => void {
    this.signalListener = listener;
    return () => {
      this.signalListener = null;
    };
  }
  write(chunk: Uint8Array): void {
    this.out.push(chunk.slice());
  }
  type(text: string | Uint8Array): void {
    this.input?.(typeof text === 'string' ? encoder.encode(text) : text);
  }
  resizeTo(cols: number, rows: number): void {
    this.current = { cols, rows };
    this.resizeListener?.();
  }
  signal(s: 'SIGTERM' | 'SIGHUP'): void {
    this.signalListener?.(s);
  }
  get output(): string {
    return this.out.map((c) => decoder.decode(c)).join('');
  }
}

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function ticketBody(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      sessionId: SESSION,
      ticket: TICKET,
      wsUrl: 'wss://edge.test/v1/term',
      expiresIn: 60,
      status: 'running',
      resume: false,
      ...overrides,
    },
  };
}

function fakeApi(route: (call: Call) => Response | undefined = () => undefined): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    const routed = route(call);
    if (routed) return Promise.resolve(routed);
    if (call.method === 'GET' && url.pathname === '/sandboxes') {
      return Promise.resolve(
        jsonResponse(200, {
          data: [toResponse(machine)],
          pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
          quota: { used: 1, limit: 2 },
        }),
      );
    }
    if (call.method === 'POST' && url.pathname === `/sandboxes/${machine.sandboxId}/terminal-sessions`) {
      return Promise.resolve(jsonResponse(201, ticketBody()));
    }
    if (call.method === 'POST' && url.pathname === `/terminal-sessions/${SESSION}/tickets`) {
      return Promise.resolve(jsonResponse(201, ticketBody({ ticket: TICKET2, resume: true })));
    }
    if (call.method === 'DELETE' && url.pathname === `/terminal-sessions/${SESSION}`) {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.resolve(jsonResponse(404, { statusCode: 404, error: 'Not Found', code: 'NOT_FOUND', message: 'x' }));
  };
  return { fetch, calls };
}

interface Harness {
  sockets: FakeSocket[];
  terminal: FakeTerminal;
  calls: Call[];
  result: Promise<RunResult>;
}

function startSh(
  argv: string[],
  options: {
    route?: (call: Call) => Response | undefined;
    terminal?: FakeTerminal;
    createSocket?: SocketFactory | null;
    env?: Record<string, string>;
  } = {},
): Harness {
  const sockets: FakeSocket[] = [];
  const terminal = options.terminal ?? new FakeTerminal();
  const { fetch, calls } = fakeApi(options.route);
  const createSocket: SocketFactory | null =
    options.createSocket === undefined
      ? (url, protocols) => {
          const socket = new FakeSocket(url, protocols);
          sockets.push(socket);
          return socket;
        }
      : options.createSocket;
  const result = runCli(argv, {
    env: {
      HADRONBOX_CONFIG_DIR: '/nonexistent/hb',
      HADRONBOX_API_KEY: TEST_KEY,
      HADRONBOX_API_URL: 'https://api.test',
      TERM: 'xterm',
      ...options.env,
    },
    fetch,
    terminal,
    createSocket,
    stdinIsTTY: terminal.stdinIsTTY,
  });
  return { sockets, terminal, calls, result };
}

async function waitFor<T>(get: () => T | undefined, label = 'condition'): Promise<T> {
  for (let i = 0; i < 400; i += 1) {
    const value = get();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const errorCode = (r: RunResult) => /kod: ([A-Z_]+)/.exec(r.stderr)?.[1];

// ------------------------------------------------------------------------------------------------ protocol

describe('hb.term.v1 framing', () => {
  it('encodes DATA (split at 64 KiB), RESIZE (uint16 BE), ACK (uint64 BE) and RESUME', () => {
    const big = new Uint8Array(65_536 + 10).fill(0x61);
    const frames = encodeDataFrames(big);
    expect(frames.map((f) => f.length)).toEqual([65_537, 11]);
    expect(frames.every((f) => f[0] === FrameType.Data)).toBe(true);
    expect([...encodeResize({ cols: 300, rows: 40 })]).toEqual([0x01, 0x01, 0x2c, 0x00, 0x28]);
    expect(() => encodeResize({ cols: 0, rows: 40 })).toThrow(RangeError);
    expect([...encodeAck(65_536)]).toEqual([0x06, 0, 0, 0, 0, 0, 1, 0, 0]);
    const resume = encodeResume({ sessionId: SESSION, resumeToken: RESUME_TOKEN, lastOffset: 5 });
    expect(resume[0]).toBe(FrameType.Resume);
    expect(JSON.parse(decoder.decode(resume.subarray(1)))).toEqual({
      sessionId: SESSION,
      resumeToken: RESUME_TOKEN,
      lastOffset: 5,
    });
  });

  it('decodes HELLO, DATA and EXIT and rejects anything else', () => {
    expect(decodeAgentFrame(hello(7))).toMatchObject({ ok: true, frame: { hello: { outOffset: 7, hostname: 'web' } } });
    expect(decodeAgentFrame(frame(FrameType.Data, 'x'))).toMatchObject({ ok: true, frame: { type: 0 } });
    expect(decodeAgentFrame(exitFrame(2))).toMatchObject({ ok: true, frame: { exit: { code: 2, signal: null } } });
    expect(decodeAgentFrame(new Uint8Array())).toMatchObject({ ok: false });
    expect(decodeAgentFrame(frame(FrameType.Resize, new Uint8Array(4)))).toMatchObject({ ok: false });
    expect(decodeAgentFrame(frame(FrameType.Exit, '{"code":"x"}'))).toMatchObject({ ok: false });
    expect(decodeAgentFrame(frame(FrameType.Data, new Uint8Array(32_769)))).toMatchObject({ ok: false });
  });

  it('puts the ticket only in the subprotocols and accepts only safe wss:// …/v1/term URLs', () => {
    expect(termSubprotocols(TICKET)).toEqual(['hb.term.v1', `hb.tkt.${TICKET}`]);
    expect(() => termSubprotocols('short')).toThrow(RangeError);
    const api = 'https://api.test';
    expect(safeTerminalWsUrl('wss://edge.test/v1/term', api)).toBe('wss://edge.test/v1/term');
    expect(safeTerminalWsUrl('ws://edge.test/v1/term', api)).toBeNull();
    expect(safeTerminalWsUrl('ws://localhost:8080/v1/term', 'http://localhost:3000')).not.toBeNull();
    expect(safeTerminalWsUrl('wss://u:p@edge.test/v1/term', api)).toBeNull();
    expect(safeTerminalWsUrl('wss://edge.test/v1/term?t=1', api)).toBeNull();
    expect(safeTerminalWsUrl('wss://edge.test/other', api)).toBeNull();
    expect(safeTerminalWsUrl('https://edge.test/v1/term', api)).toBeNull();
  });

  it('close codes: end, retry (with or without back-off) or give up', () => {
    expect(closeAction(1000, false)).toEqual({ kind: 'end', reason: 'closed' });
    expect(closeAction(4404, false)).toEqual({ kind: 'end', reason: 'not-found' });
    expect(closeAction(4408, false)).toEqual({ kind: 'end', reason: 'max-duration' });
    expect(closeAction(1001, false)).toEqual({ kind: 'retry', immediate: true });
    expect(closeAction(4409, false)).toEqual({ kind: 'retry', immediate: false });
    expect(closeAction(1006, false)).toEqual({ kind: 'retry', immediate: false });
    expect(closeAction(4555, false)).toEqual({ kind: 'retry', immediate: false });
    expect(closeAction(4401, false)).toEqual({ kind: 'retry', immediate: true });
    expect(closeAction(4401, true)).toEqual({ kind: 'lost', reason: 'unauthorized' });
    expect(closeAction(4410, false)).toEqual({ kind: 'lost', reason: 'taken-over' });
    expect(closeAction(4429, false)).toEqual({ kind: 'lost', reason: 'limit' });
    expect(closeAction(4400, false)).toEqual({ kind: 'lost', reason: 'protocol' });
    expect(backoffDelay(0, 0.5)).toBe(500);
    expect(backoffDelay(10, 0.5)).toBe(8000);
  });

  it('parses the ticket strictly and maps $TERM to an accepted terminal type', () => {
    expect(parseTerminalTicket(ticketBody().data)).toEqual({
      sessionId: SESSION,
      ticket: TICKET,
      wsUrl: 'wss://edge.test/v1/term',
      status: 'running',
      resume: false,
    });
    expect(() => parseTerminalTicket({ ...ticketBody().data, ticket: 'x' })).toThrow();
    expect(() => parseTerminalTicket({ ...ticketBody().data, status: 'paused' })).toThrow();
    expect(terminalTerm('screen-256color')).toBe('screen-256color');
    expect(terminalTerm('alacritty')).toBe('xterm-256color');
    expect(terminalTerm(undefined)).toBe('xterm-256color');
  });
});

// ------------------------------------------------------------------------------------------------ command

describe('hb sh', () => {
  it('opens a session, streams both ways, follows the window size and exits with the remote code', async () => {
    const h = startSh(['sh', 'web']);
    const socket = await waitFor(() => h.sockets[0], 'socket');
    expect(socket.url).toBe('wss://edge.test/v1/term');
    expect(socket.protocols).toEqual(['hb.term.v1', `hb.tkt.${TICKET}`]);
    expect(socket.binaryType).toBe('arraybuffer');
    expect(h.calls.find((c) => c.method === 'POST')?.body).toEqual({
      cols: 120,
      rows: 40,
      term: 'xterm',
      clientKind: 'cli',
    });
    expect(h.terminal.raw).toEqual([true]);

    h.terminal.type('l'); // typed before the shell is attached: kept
    socket.open();
    socket.receive(hello());
    expect(socket.types()).toEqual([FrameType.Resize, FrameType.Data]);
    expect(decoder.decode(socket.sent[1]!.subarray(1))).toBe('l');

    h.terminal.type('s\r');
    h.terminal.type(new Uint8Array([0x03])); // Ctrl+C goes to the machine as a byte
    h.terminal.resizeTo(100, 30);
    h.terminal.resizeTo(100, 30); // unchanged: no second RESIZE
    socket.receive(frame(FrameType.Data, 'merhaba\r\n'));
    socket.receive(exitFrame(3));

    const result = await h.result;
    expect(result.code).toBe(3);
    expect(h.terminal.output).toBe('merhaba\r\n');
    expect(socket.sent.slice(2).map((m) => [...m])).toEqual([
      [FrameType.Data, ...encoder.encode('s\r')],
      [FrameType.Data, 0x03],
      [...encodeResize({ cols: 100, rows: 30 })],
    ]);
    expect(h.terminal.raw).toEqual([true, false]);
    expect(h.terminal.inputStopped).toBe(true);
    expect(h.calls.at(-1)).toMatchObject({ method: 'DELETE', path: `/terminal-sessions/${SESSION}` });
  });

  it('sends the command after -- (several words are quoted) and exits 128+n when the process died from a signal', async () => {
    const h = startSh(['sh', 'web', '--', 'echo', 'a b']);
    const socket = await waitFor(() => h.sockets[0], 'socket');
    expect(h.calls.find((c) => c.method === 'POST')?.body).toMatchObject({ command: "echo 'a b'" });
    socket.open();
    socket.receive(hello());
    socket.receive(exitFrame(null, 'SIGKILL'));
    expect((await h.result).code).toBe(137);
  });

  it('acknowledges every 64 KiB of output', async () => {
    const h = startSh(['sh', 'web']);
    const socket = await waitFor(() => h.sockets[0], 'socket');
    socket.open();
    socket.receive(hello());
    socket.receive(frame(FrameType.Data, new Uint8Array(32_768)));
    socket.receive(frame(FrameType.Data, new Uint8Array(32_768)));
    socket.receive(exitFrame(0));
    expect((await h.result).code).toBe(0);
    expect(socket.sent.map((m) => [...m]).find((m) => m[0] === FrameType.Ack)).toEqual([...encodeAck(65_536)]);
  });

  it('reconnects after a drop with a new ticket and RESUME from the last offset', async () => {
    const h = startSh(['sh', 'web']);
    const first = await waitFor(() => h.sockets[0], 'socket');
    first.open();
    first.receive(hello());
    first.receive(frame(FrameType.Data, 'abc'));
    first.drop(1001);
    const second = await waitFor(() => h.sockets[1], 'second socket');
    expect(second.protocols).toEqual(['hb.term.v1', `hb.tkt.${TICKET2}`]);
    expect(h.calls.find((c) => c.path === `/terminal-sessions/${SESSION}/tickets`)?.body).toEqual({
      cols: 120,
      rows: 40,
    });
    second.open();
    expect(second.types()[0]).toBe(FrameType.Resume);
    expect(JSON.parse(decoder.decode(second.sent[0]!.subarray(1)))).toMatchObject({ lastOffset: 3 });
    second.receive(hello(3));
    second.receive(exitFrame(0));
    const result = await h.result;
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('yeniden bağlanılıyor');
  });

  it('a session closed by the server (4404) ends with 125 and TERMINAL_SESSION_ENDED', async () => {
    const h = startSh(['sh', 'web']);
    const socket = await waitFor(() => h.sockets[0], 'socket');
    socket.open();
    socket.receive(hello());
    socket.drop(4404);
    const result = await h.result;
    expect(result.code).toBe(125);
    expect(errorCode(result)).toBe('TERMINAL_SESSION_ENDED');
    expect(h.terminal.raw).toEqual([true, false]);
  });

  it('Ctrl+C before the shell is attached cancels (130) and still ends the session', async () => {
    const h = startSh(['sh', 'web']);
    await waitFor(() => h.sockets[0], 'socket');
    h.terminal.type(new Uint8Array([0x03]));
    const result = await h.result;
    expect(result.code).toBe(130);
    expect(errorCode(result)).toBe('INTERRUPTED');
    expect(h.calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('SIGTERM / SIGHUP end the session and restore the terminal', async () => {
    const h = startSh(['sh', 'web']);
    const socket = await waitFor(() => h.sockets[0], 'socket');
    socket.open();
    socket.receive(hello());
    h.terminal.signal('SIGHUP');
    const result = await h.result;
    expect(result.code).toBe(130);
    expect(socket.closedWith).toBe(1000);
    expect(h.terminal.raw).toEqual([true, false]);
    expect(h.calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('waits for a waking machine before connecting', async () => {
    let polls = 0;
    const h = startSh(['sh', 'web'], {
      route: (call) => {
        if (call.method === 'POST' && call.path.endsWith('/terminal-sessions'))
          return jsonResponse(201, ticketBody({ status: 'waking' }));
        if (call.method === 'GET' && call.path === `/sandboxes/${machine.sandboxId}`) {
          polls += 1;
          return jsonResponse(200, { data: toResponse({ ...machine, status: 'running' }) });
        }
        return undefined;
      },
    });
    const socket = await waitFor(() => h.sockets[0], 'socket');
    expect(polls).toBe(1);
    socket.open();
    socket.receive(hello());
    socket.receive(exitFrame(0));
    const result = await h.result;
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('Makine devam ettiriliyor');
  });

  it('the open-terminal limit (402 PLAN_LIMIT_TERMINALS) is explained; nothing is opened', async () => {
    const h = startSh(['sh', 'web'], {
      route: (call) =>
        call.method === 'POST'
          ? jsonResponse(402, {
              statusCode: 402,
              error: 'Payment Required',
              code: 'PLAN_LIMIT_TERMINALS',
              message: 'limit',
              details: { resource: 'terminalSessions', limit: 3, used: 3, planBased: true, paymentsEnabled: false },
            })
          : undefined,
    });
    const result = await h.result;
    expect(result.code).toBe(125);
    expect(errorCode(result)).toBe('PLAN_LIMIT_TERMINALS');
    expect(result.stderr).toContain('Eşzamanlı terminal oturumu sınırına ulaştın (3/3).');
    expect(result.stderr).toContain('Açık bir terminal oturumunu');
    expect(h.sockets).toHaveLength(0);
    expect(h.terminal.raw).toEqual([]);
  });

  it('an insufficient balance (402 CREDIT_INSUFFICIENT) points to the balance page', async () => {
    const h = startSh(['sh', 'web'], {
      route: (call) =>
        call.method === 'POST'
          ? jsonResponse(402, { statusCode: 402, error: 'Payment Required', code: 'CREDIT_INSUFFICIENT', message: 'x' })
          : undefined,
    });
    const result = await h.result;
    expect(result.code).toBe(125);
    expect(errorCode(result)).toBe('CREDIT_INSUFFICIENT');
    expect(result.stderr).toContain('/panel/bakiye');
  });

  it('refuses a non-terminal stdin, --json, a missing machine and a runtime without WebSocket', async () => {
    const pipe = new FakeTerminal();
    pipe.stdinIsTTY = false;
    const noTty = await startSh(['sh', 'web'], { terminal: pipe }).result;
    expect(errorCode(noTty)).toBe('SH_REQUIRES_TTY');
    expect(noTty.stderr).toContain('hb exec');
    expect(errorCode(await startSh(['sh']).result)).toBe('MISSING_ARGUMENT');
    expect(errorCode(await startSh(['sh', 'web', '--', ' ']).result)).toBe('MISSING_ARGUMENT');
    const json = await startSh(['sh', 'web', '--json']).result;
    expect(JSON.parse(json.stdout)).toMatchObject({ error: { code: 'CONFLICTING_OPTIONS' }, exitCode: 125 });
    const old = await startSh(['sh', 'web'], { createSocket: null }).result;
    expect(errorCode(old)).toBe('SH_WEBSOCKET_UNAVAILABLE');
    expect(old.stderr).toContain('Node.js 22');
  });

  it('never opens a terminal URL that is not wss://…/v1/term', async () => {
    const h = startSh(['sh', 'web'], {
      route: (call) =>
        call.method === 'POST' ? jsonResponse(201, ticketBody({ wsUrl: 'wss://evil.test/v1/term?x=1' })) : undefined,
    });
    const result = await h.result;
    expect(errorCode(result)).toBe('TERMINAL_BAD_WS_URL');
    expect(h.sockets).toHaveLength(0);
    expect(h.calls.some((c) => c.method === 'DELETE')).toBe(true);
  });
});

describe('sh outcome → exit code / error', () => {
  it('maps every way a session can end', () => {
    expect(outcomeResult({ kind: 'exit', exit: { code: 0, signal: null } })).toBe(0);
    expect(outcomeResult({ kind: 'exit', exit: { code: null, signal: 'SIGINT' } })).toBe(130);
    const code = (r: ReturnType<typeof outcomeResult>) => (typeof r === 'number' ? r : r.code);
    expect(code(outcomeResult({ kind: 'ended', reason: 'max-duration' }))).toBe('TERMINAL_MAX_DURATION');
    expect(code(outcomeResult({ kind: 'lost', reason: 'gave-up' }))).toBe('TERMINAL_CONNECTION_LOST');
    expect(code(outcomeResult({ kind: 'lost', reason: 'taken-over' }))).toBe('TERMINAL_TAKEN_OVER');
    expect(code(outcomeResult({ kind: 'lost', reason: 'limit' }))).toBe('TERMINAL_CONNECTION_LIMIT');
    expect(code(outcomeResult({ kind: 'lost', reason: 'unauthorized' }))).toBe('TERMINAL_UNAUTHORIZED');
    const closed = outcomeResult({ kind: 'lost', reason: 'protocol', closeCode: 4400 });
    expect(typeof closed !== 'number' && closed.messageIn('tr')).toContain('4400');
    expect(code(outcomeResult({ kind: 'interrupted', signal: 'SIGTERM' }))).toBe('INTERRUPTED');
  });
});

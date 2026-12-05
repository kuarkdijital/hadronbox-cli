import { describe, expect, it } from 'vitest';
import {
  exitCodeForStatus,
  idleTimeoutRangeMessage,
  mapApiError,
  parseApiErrorBody,
  parseRetryAfter,
  planLimitMessage,
} from '../src/errors/api-error-map';
import { ExitCode } from '../src/errors/exit-codes';
import { TEST_KEY } from './helpers';

const body = (statusCode: number, code: string, message = 'server says') => ({
  statusCode,
  error: 'Err',
  code,
  message,
});

describe('mapApiError', () => {
  it.each([
    [400, 'VALIDATION', ExitCode.USAGE],
    [401, 'INVALID_API_KEY', ExitCode.AUTH],
    [401, 'UNAUTHENTICATED', ExitCode.AUTH],
    [403, 'SESSION_REQUIRED', ExitCode.AUTH],
    [403, 'EMAIL_NOT_VERIFIED', ExitCode.AUTH],
    [403, 'ORG_REQUIRES_TWO_FACTOR', ExitCode.AUTH],
    [403, 'FORBIDDEN_ROLE', ExitCode.AUTH],
    [402, 'PLAN_LIMIT_MACHINES', ExitCode.PLAN_LIMIT],
    [402, 'PLAN_UPGRADE_REQUIRED', ExitCode.PLAN_LIMIT],
    [404, 'SANDBOX_NOT_FOUND', ExitCode.NOT_FOUND],
    [409, 'INVALID_STATE', ExitCode.INVALID_STATE],
    [409, 'NAME_TAKEN', ExitCode.INVALID_STATE],
  ])('%i %s → exit %i, code kept', (status, code, exit) => {
    const error = mapApiError({ status, body: body(status, code) });
    expect(error.code).toBe(code);
    expect(error.exitCode).toBe(exit);
    expect(error.httpStatus).toBe(status);
    expect(error.details).toMatchObject({ httpStatus: status, apiCode: code });
  });

  it('uses CLI copy, not the server message, for known codes (tr default + en)', () => {
    const error = mapApiError({ status: 402, body: body(402, 'PLAN_LIMIT_MACHINES', 'Machine limit reached') });
    expect(error.messageIn('tr')).toBe('Makine sınırına ulaştın. Kullanmadığın bir makineyi silip tekrar dene.');
    expect(error.messageIn('en')).toBe(
      'You have reached your machine limit. Delete a machine you no longer use and try again.',
    );
  });

  it('code beats status for the exit code', () => {
    expect(mapApiError({ status: 400, body: body(400, 'INVALID_STATE') }).exitCode).toBe(ExitCode.INVALID_STATE);
    expect(mapApiError({ status: 400, body: body(400, 'SNAPSHOT_NOT_FOUND') }).exitCode).toBe(ExitCode.NOT_FOUND);
  });

  it('includes the server text in VALIDATION messages (joined Nest arrays)', () => {
    const error = mapApiError({
      status: 400,
      body: { statusCode: 400, code: 'VALIDATION', message: ['name too long', 'size invalid'] },
    });
    expect(error.messageIn('tr')).toBe('İstek doğrulanamadı: name too long; size invalid');
  });

  it('future PLAN_LIMIT_* codes get generic plan copy and exit 5', () => {
    const error = mapApiError({ status: 402, body: body(402, 'PLAN_LIMIT_FUTURE_THING') });
    expect(error.code).toBe('PLAN_LIMIT_FUTURE_THING');
    expect(error.exitCode).toBe(ExitCode.PLAN_LIMIT);
    expect(error.messageIn('tr')).toContain('Paketinin sınırına ulaştın');
  });

  it('PLAN_LIMIT_SIZE: allowed sizes from details, TR/EN, exit 5; plain copy without/with bad details', () => {
    const details = {
      size: 'large',
      vcpu: 4,
      memoryMib: 8192,
      maxVcpu: 2,
      maxMemoryMib: 2048,
      allowedSizes: ['small'],
    };
    const error = mapApiError({ status: 402, body: { ...body(402, 'PLAN_LIMIT_SIZE'), details } });
    expect(error.code).toBe('PLAN_LIMIT_SIZE');
    expect(error.exitCode).toBe(ExitCode.PLAN_LIMIT);
    expect(error.messageIn('tr')).toBe(
      '"large" boyutu paketine dahil değil (makine başına en fazla 2 vCPU / 2 GiB RAM). İzin verilen boyutlar: small.',
    );
    expect(error.messageIn('en')).toContain('Allowed sizes: small.');
    expect(error.details).toMatchObject({ apiDetails: details });
    const plain = mapApiError({ status: 402, body: body(402, 'PLAN_LIMIT_SIZE') });
    expect(plain.messageIn('tr')).toContain('Daha küçük bir boyut seç');
    expect(plain.messageIn('en')).toContain('Choose a smaller size');
    expect(plain.messageIn('en')).not.toMatch(/upgrade|Pro/i);
    const hostile = mapApiError({
      status: 402,
      body: { ...body(402, 'PLAN_LIMIT_SIZE'), details: { ...details, size: 'Large‮; rm -rf' } },
    });
    expect(hostile.messageIn('tr')).toBe(plain.messageIn('tr'));
  });

  it('unknown codes show the sanitized server message and never leak a key', () => {
    const error = mapApiError({ status: 418, body: body(418, 'TEAPOT', `bad ${TEST_KEY}\nline`) });
    expect(error.code).toBe('TEAPOT');
    expect(error.exitCode).toBe(ExitCode.GENERAL);
    expect(error.messageIn('tr')).toBe('bad hb_live_••••a1a1 line');
  });

  it('429 → RATE_LIMITED, exit 7, Retry-After surfaced', () => {
    const error = mapApiError({ status: 429, body: body(429, 'TOO_MANY_REQUESTS'), retryAfter: '12' });
    expect(error.code).toBe('RATE_LIMITED');
    expect(error.exitCode).toBe(ExitCode.NETWORK);
    expect(error.messageIn('tr')).toBe('Çok fazla istek gönderildi. 12 sn sonra tekrar dene.');
    expect(error.details).toMatchObject({ retryAfterSeconds: 12, apiCode: 'TOO_MANY_REQUESTS' });
  });

  it.each([502, 503, 504])('%i → SERVICE_UNAVAILABLE, exit 7', (status) => {
    const error = mapApiError({ status, body: '<html>bad gateway</html>' });
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
    expect(error.exitCode).toBe(ExitCode.NETWORK);
  });

  it('HOST_CAPACITY_EXHAUSTED → retryable message with the wait, MACHINE_IMAGE_UNAVAILABLE → image message', () => {
    const full = mapApiError({ status: 503, body: body(503, 'HOST_CAPACITY_EXHAUSTED'), retryAfter: '30' });
    expect(full.code).toBe('HOST_CAPACITY_EXHAUSTED');
    expect(full.messageIn('en')).toContain('in 30 s');
    expect(mapApiError({ status: 503, body: body(503, 'HOST_CAPACITY_EXHAUSTED') }).messageIn('en')).toContain(
      'in 30 s',
    );
    const image = mapApiError({ status: 503, body: body(503, 'MACHINE_IMAGE_UNAVAILABLE') });
    expect(image.code).toBe('MACHINE_IMAGE_UNAVAILABLE');
    expect(image.messageIn('en')).toContain('image is not available');
  });

  it('SNAPSHOTS_UNAVAILABLE (503) → its own message, not the generic service-unavailable one', () => {
    const mapped = mapApiError({ status: 503, body: body(503, 'SNAPSHOTS_UNAVAILABLE') });
    expect(mapped.code).toBe('SNAPSHOTS_UNAVAILABLE');
    expect(mapped.messageIn('en')).toContain('Taking snapshots is turned off');
    expect(mapped.messageIn('tr')).toContain('Snapshot alma');
  });

  it('SANDBOX_HOST_UNAVAILABLE (503 + Retry-After) → host-specific message, exit 7', () => {
    const error = mapApiError({ status: 503, body: body(503, 'SANDBOX_HOST_UNAVAILABLE'), retryAfter: '5' });
    expect(error.code).toBe('SANDBOX_HOST_UNAVAILABLE');
    expect(error.exitCode).toBe(ExitCode.NETWORK);
    expect(error.messageIn('tr')).toBe('Makinenin sunucusu şu an yanıt vermiyor. 5 sn sonra tekrar dene.');
    expect(error.details).toMatchObject({ retryAfterSeconds: 5, apiCode: 'SANDBOX_HOST_UNAVAILABLE' });
    expect(mapApiError({ status: 503, body: body(503, 'SANDBOX_HOST_UNAVAILABLE') }).messageIn('en')).toContain(
      'in 5 s',
    );
  });

  it('AUTH_BUSY (503 from login queue) → SERVICE_UNAVAILABLE', () => {
    expect(mapApiError({ status: 503, body: body(503, 'AUTH_BUSY') }).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('426 or CLI_UPGRADE_REQUIRED → upgrade message', () => {
    expect(mapApiError({ status: 426, body: null })).toMatchObject({ code: 'CLI_UPGRADE_REQUIRED', exitCode: 8 });
    expect(mapApiError({ status: 400, body: body(400, 'CLI_UPGRADE_REQUIRED') })).toMatchObject({ exitCode: 8 });
  });

  it('bodies without a code fall back by status', () => {
    expect(mapApiError({ status: 401, body: null }).code).toBe('INVALID_API_KEY');
    expect(mapApiError({ status: 500, body: null })).toMatchObject({ code: 'SERVER_ERROR', exitCode: 1 });
    expect(mapApiError({ status: 404, body: 'nope' })).toMatchObject({ code: 'HTTP_ERROR', exitCode: 4 });
    expect(mapApiError({ status: 409, body: {} })).toMatchObject({ code: 'HTTP_ERROR', exitCode: 6 });
  });
});

describe('helpers', () => {
  it('parseApiErrorBody ignores malformed fields', () => {
    expect(parseApiErrorBody({ code: 'lower_case', message: 5, details: { a: 1 } })).toEqual({ details: { a: 1 } });
    expect(parseApiErrorBody('x')).toBeNull();
  });

  it('exitCodeForStatus', () => {
    expect([400, 401, 402, 403, 404, 408, 409, 410, 422, 426, 429, 500, 503].map(exitCodeForStatus)).toEqual([
      2, 3, 5, 3, 4, 7, 6, 4, 2, 8, 7, 1, 7,
    ]);
  });

  it('parseRetryAfter handles seconds and HTTP dates', () => {
    expect(parseRetryAfter('5')).toBe(5);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 0)).toBe(10);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

describe('uniform limit details', () => {
  const details = { resource: 'snapshots', limit: 5, used: 5, planBased: true, paymentsEnabled: false };

  it('plan limit: "yakında" tail while payments are off, link when on, none for platform constants', () => {
    expect(planLimitMessage(details)).toEqual({
      tr: 'Snapshot sınırına ulaştın (5/5). Daha yüksek limitler ücretli paketler açıldığında gelecek.',
      en: 'You have reached the snapshot limit (5/5). Higher limits come when the paid packages open.',
    });
    expect(planLimitMessage({ ...details, paymentsEnabled: true })?.tr).toContain(
      'https://hadronbox.tr/panel/faturalama',
    );
    expect(planLimitMessage({ ...details, resource: 'secrets', planBased: false })).toEqual({
      tr: 'Secret sınırına ulaştın (5/5).',
      en: 'You have reached the secret limit (5/5).',
    });
  });

  it('terminal sessions, preview ports and persistent disk have their own labels (used/limit)', () => {
    const base = { limit: 3, used: 3, planBased: true, paymentsEnabled: false };
    expect(planLimitMessage({ ...base, resource: 'terminalSessions' })?.tr).toContain(
      'Eşzamanlı terminal oturumu sınırına ulaştın (3/3).',
    );
    expect(planLimitMessage({ ...base, resource: 'exposedPorts', limit: 2, used: 2 })?.en).toContain(
      'open preview port limit (2/2)',
    );
    const storage = mapApiError({
      status: 402,
      body: {
        ...body(402, 'PLAN_LIMIT_STORAGE'),
        details: { ...base, resource: 'storageMib', limit: 20480, used: 20480 },
      },
    });
    expect(storage.code).toBe('PLAN_LIMIT_STORAGE');
    expect(storage.exitCode).toBe(ExitCode.PLAN_LIMIT);
    expect(storage.messageIn('tr')).toContain('Kalıcı disk (MiB) sınırına ulaştın (20480/20480).');
    const plain = mapApiError({ status: 402, body: body(402, 'PLAN_LIMIT_STORAGE') });
    expect(plain.messageIn('tr')).toContain('Kalıcı disk (/workspace) sınırına ulaştın');
    expect(plain.messageIn('en')).toContain('persistent disk (/workspace) limit');
  });

  it('malformed details fall back (null)', () => {
    for (const bad of [
      undefined,
      'x',
      { ...details, resource: 'unknown' },
      { ...details, limit: -1 },
      { ...details, used: 1.5 },
      { ...details, planBased: 'yes' },
      { ...details, paymentsEnabled: null },
    ]) {
      expect(planLimitMessage(bad as never)).toBeNull();
    }
    expect(idleTimeoutRangeMessage({ min: 5, max: 'x', requested: 3 })).toBeNull();
    expect(idleTimeoutRangeMessage(undefined)).toBeNull();
  });

  it('mapApiError: PLAN_UPGRADE_REQUIRED with member details, AUTO_PAUSE_REQUIRED → exit PLAN_LIMIT', () => {
    const members = mapApiError({
      status: 402,
      body: { ...body(402, 'PLAN_UPGRADE_REQUIRED'), details: { ...details, resource: 'members', limit: 1, used: 1 } },
    });
    expect(members.exitCode).toBe(ExitCode.PLAN_LIMIT);
    expect(members.localized.tr).toBe(
      'Üye sınırına ulaştın (1/1). Daha yüksek limitler ücretli paketler açıldığında gelecek.',
    );
    const autoPause = mapApiError({ status: 403, body: body(403, 'AUTO_PAUSE_REQUIRED') });
    expect(autoPause.exitCode).toBe(ExitCode.PLAN_LIMIT);
    const range = mapApiError({
      status: 400,
      body: { ...body(400, 'IDLE_TIMEOUT_OUT_OF_RANGE'), details: { min: 5, max: 15, requested: 20 } },
    });
    expect(range.exitCode).toBe(ExitCode.USAGE);
    expect(range.localized.tr).toBe('Boşta kalma süresi 5–15 dakika arasında olmalı (istenen: 20).');
  });
});

describe('COMMAND_BLOCKED (exec command scan)', () => {
  const blocked = (details: unknown) =>
    mapApiError({ status: 400, body: { ...body(400, 'COMMAND_BLOCKED', 'server text'), details } });

  it('address refusal: names the word and the canonical host, adds the way around; usage exit code', () => {
    const error = blocked({
      reason: 'loopback',
      target: { text: '12:00', host: '0.0.0.12' },
      hint: 'use_shell_or_script',
    });
    expect(error).toMatchObject({ code: 'COMMAND_BLOCKED', exitCode: ExitCode.USAGE });
    expect(error.localized.tr).toBe(
      'Güvenlik taraması komutu çalıştırmadı: komut içindeki "12:00" bir ağ adresi (0.0.0.12) gibi göründüğü için engellendi; komut başlamadı.\n' +
        'Çözüm: komutu "hb sh <makine>" ile etkileşimli terminalde çalıştır ya da bir betik dosyasına yaz, "hb cp betik.sh <makine>:betik.sh" ile gönder ve "hb exec <makine> -- sh betik.sh" ile çalıştır.',
    );
    expect(error.localized.en).toContain('"12:00" in the command looks like a network address (0.0.0.12)');
    expect(error.localized.en).toContain('"hb exec <machine> -- sh script.sh"');
    expect(error.details).toMatchObject({ apiCode: 'COMMAND_BLOCKED', apiDetails: { target: { text: '12:00' } } });
  });

  it('host equal to the word is not repeated', () => {
    const error = blocked({ reason: 'not_allowlisted', target: { text: 'example.com', host: 'example.com' } });
    expect(error.localized.tr).toContain('"example.com" bir ağ adresi gibi göründüğü');
  });

  it('intentional blocks say why and offer no workaround', () => {
    const error = blocked({
      reason: 'metadata',
      // Neutral placeholder: the CLI only renders what the API sent (a link-local IP would trip the export leak scan).
      target: { text: 'http://metadata.example/', host: 'metadata.example' },
    });
    expect(error.localized.tr).toBe(
      'Güvenlik taraması komutu çalıştırmadı: komut içindeki "http://metadata.example/" bir bulut meta veri servisine erişiyor; bu erişim her zaman engellidir. Komut başlamadı.',
    );
    expect(error.localized.tr).not.toContain('hb sh');
    expect(blocked({ reason: 'escape_path', target: { text: '/var/run/docker.sock' } }).localized.en).toContain(
      'is a path out of the machine',
    );
  });

  it('malformed details fall back to the fixed copy; control characters in the word are stripped', () => {
    expect(blocked(undefined).localized.tr).toContain('Güvenlik taraması komutu çalıştırmadı; komut başlamadı.');
    expect(blocked({ reason: 'weird', target: { text: 'x' } }).localized.tr).toContain('komut başlamadı');
    expect(blocked({ reason: 'loopback', target: { text: 'a\u001b[31mb' } }).localized.tr).not.toContain('\u001b');
  });
});

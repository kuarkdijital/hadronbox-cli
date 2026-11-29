import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExitCode } from '../src/errors/exit-codes';
import { runCli, type RunResult } from './helpers';

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hb-config-cmd-'));
  file = path.join(dir, 'config.json');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function hb(argv: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return runCli(argv, { env: { HADRONBOX_CONFIG_DIR: dir, ...env } });
}

async function readJson(): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8'));
}

describe('hb config get', () => {
  it('prints every setting with its source (defaults)', async () => {
    const result = await hb(['config', 'get']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('apiUrl:');
    expect(result.stdout).toContain('https://api.hadronbox.tr (varsayılan)');
    expect(result.stdout).toContain('lang:');
    expect(result.stdout).toContain('profile:');
    expect(result.stdout).toContain('default');
  });

  it('prints only the value for one key (scriptable)', async () => {
    const result = await hb(['config', 'get', 'apiUrl']);
    expect(result).toMatchObject({ code: 0, stdout: 'https://api.hadronbox.tr\n' });
  });

  it('--json carries value, source and stored', async () => {
    await hb(['config', 'set', 'lang', 'en']);
    const result = await hb(['config', 'get', 'lang', '--json']);
    expect(JSON.parse(result.stdout)).toEqual({ key: 'lang', value: 'en', source: 'profile', stored: 'en' });
  });

  it('reports an environment override as the source', async () => {
    const result = await hb(['config', 'get', 'apiUrl', '--json'], { HADRONBOX_API_URL: 'https://api.example.test/' });
    expect(JSON.parse(result.stdout)).toEqual({
      key: 'apiUrl',
      value: 'https://api.example.test',
      source: 'env',
      stored: null,
    });
  });

  it('accepts the api-url spelling and rejects unknown keys (exit 2)', async () => {
    expect((await hb(['config', 'get', 'api-url'])).code).toBe(0);
    const bad = await hb(['config', 'get', 'color', '--json']);
    expect(bad.code).toBe(ExitCode.USAGE);
    expect(JSON.parse(bad.stdout).error.code).toBe('UNKNOWN_CONFIG_KEY');
  });

  it('does not create the config file or directory', async () => {
    const missing = path.join(dir, 'nope');
    const result = await runCli(['config', 'get'], { env: { HADRONBOX_CONFIG_DIR: missing } });
    expect(result.code).toBe(0);
    await expect(stat(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('hb config set', () => {
  it('writes apiUrl normalized, mode 0600, atomically (no temp file left)', async () => {
    const result = await hb(['config', 'set', 'apiUrl', ' https://api.example.test/v1/// ']);
    expect(result.code).toBe(0);
    expect(await readJson()).toEqual({
      version: 1,
      profiles: { default: { apiUrl: 'https://api.example.test/v1' } },
    });
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(dir)).mode & 0o077).toBe(0);
    }
    expect(await readdir(dir)).toEqual(['config.json']);
    const get = await hb(['config', 'get', 'apiUrl']);
    expect(get.stdout).toBe('https://api.example.test/v1\n');
  });

  it('allows http only for loopback and refuses credentials, query and other schemes without writing', async () => {
    expect((await hb(['config', 'set', 'apiUrl', 'http://127.0.0.1:3000'])).code).toBe(0);
    for (const bad of [
      'http://api.example.test',
      'https://user:secret@api.example.test',
      'https://api.example.test/?x=1',
      'ftp://api.example.test',
      'not a url',
    ]) {
      const before = await readFile(file, 'utf8');
      const result = await hb(['config', 'set', 'apiUrl', bad, '--json']);
      expect(result.code).toBe(ExitCode.USAGE);
      expect(JSON.parse(result.stdout).error.code).toBe('INVALID_API_URL');
      expect(result.stdout).not.toContain('secret');
      expect(await readFile(file, 'utf8')).toBe(before);
    }
  });

  it('validates lang and applies it to later runs, below --lang and HADRONBOX_LANG', async () => {
    const bad = await hb(['config', 'set', 'lang', 'de', '--json']);
    expect(bad.code).toBe(ExitCode.USAGE);
    expect(JSON.parse(bad.stdout).error.code).toBe('INVALID_CONFIG_VALUE');
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });

    expect((await hb(['config', 'set', 'lang', 'EN'])).code).toBe(0);
    expect(await readJson()).toEqual({ version: 1, profiles: { default: { lang: 'en' } } });

    const english = await hb(['config', 'get', 'color']);
    expect(english.stderr).toContain('Unknown setting');
    const flag = await hb(['config', 'get', 'color', '--lang', 'tr']);
    expect(flag.stderr).toContain('Bilinmeyen ayar');
    const env = await hb(['config', 'get', 'color'], { HADRONBOX_LANG: 'tr' });
    expect(env.stderr).toContain('Bilinmeyen ayar');
    const source = await hb(['config', 'get', 'lang', '--json', '--lang', 'tr']);
    expect(JSON.parse(source.stdout)).toMatchObject({ value: 'tr', source: 'flag', stored: 'en' });
  });

  it('keeps settings per profile and switches the active profile', async () => {
    await hb(['config', 'set', 'apiUrl', 'https://one.example.test']);
    await hb(['config', 'set', 'apiUrl', 'http://localhost:3000', '--profile', 'dev']);
    expect((await hb(['config', 'set', 'profile', 'dev'])).code).toBe(0);
    expect(await readJson()).toEqual({
      version: 1,
      activeProfile: 'dev',
      profiles: { default: { apiUrl: 'https://one.example.test' }, dev: { apiUrl: 'http://localhost:3000' } },
    });
    expect((await hb(['config', 'get', 'apiUrl'])).stdout).toBe('http://localhost:3000\n');
    expect((await hb(['config', 'get', 'apiUrl', '--profile', 'default'])).stdout).toBe('https://one.example.test\n');
  });

  it('refuses an invalid profile name', async () => {
    const result = await hb(['config', 'set', 'profile', 'Bad Name', '--json']);
    expect(result.code).toBe(ExitCode.USAGE);
    expect(JSON.parse(result.stdout).error.code).toBe('INVALID_PROFILE');
  });

  it('needs a key and a value (exit 2) and takes no more than two arguments', async () => {
    expect((await hb(['config', 'set'])).code).toBe(ExitCode.USAGE);
    expect((await hb(['config', 'set', 'lang'])).code).toBe(ExitCode.USAGE);
    expect((await hb(['config', 'set', 'lang', 'en', 'tr'])).code).toBe(ExitCode.USAGE);
  });

  it('keeps the credential binding when apiUrl changes and warns that the stored key will not be sent', async () => {
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        profiles: { default: { apiUrl: 'https://api.hadronbox.tr', credentialOrigin: 'https://api.hadronbox.tr' } },
      }),
      { mode: 0o600 },
    );
    const result = await hb(['config', 'set', 'apiUrl', 'https://evil.example.test']);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('gönderilmez');
    expect(result.stderr).toContain('hb login');
    expect(await readJson()).toEqual({
      version: 1,
      profiles: { default: { apiUrl: 'https://evil.example.test', credentialOrigin: 'https://api.hadronbox.tr' } },
    });
  });

  it('warns when an environment variable overrides the stored value', async () => {
    const result = await hb(['config', 'set', 'apiUrl', 'https://one.example.test'], {
      HADRONBOX_API_URL: 'https://api.example.test',
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('HADRONBOX_API_URL');
  });

  it('--json reports the key, value and file', async () => {
    const result = await hb(['config', 'set', 'lang', 'tr', '--json']);
    expect(JSON.parse(result.stdout)).toEqual({ key: 'lang', value: 'tr', profile: 'default', file });
  });
});

describe('hb config unset', () => {
  it('removes a key and drops an empty profile entry', async () => {
    await hb(['config', 'set', 'apiUrl', 'https://one.example.test']);
    await hb(['config', 'set', 'lang', 'en']);
    expect((await hb(['config', 'unset', 'apiUrl'])).code).toBe(0);
    expect(await readJson()).toEqual({ version: 1, profiles: { default: { lang: 'en' } } });
    await hb(['config', 'unset', 'lang']);
    expect(await readJson()).toEqual({ version: 1, profiles: {} });
    expect((await hb(['config', 'get', 'apiUrl'])).stdout).toBe('https://api.hadronbox.tr\n');
  });

  it('keeps credentialOrigin and clears the active profile', async () => {
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        activeProfile: 'dev',
        profiles: { dev: { apiUrl: 'http://localhost:3000', credentialOrigin: 'http://localhost:3000' } },
      }),
      { mode: 0o600 },
    );
    await hb(['config', 'unset', 'apiUrl', '--profile', 'dev']);
    expect(await readJson()).toMatchObject({ profiles: { dev: { credentialOrigin: 'http://localhost:3000' } } });
    await hb(['config', 'unset', 'profile']);
    expect(await readJson()).not.toHaveProperty('activeProfile');
  });

  it('unset apiUrl warns when the stored key is bound to another origin (not sent to the default)', async () => {
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        profiles: { default: { apiUrl: 'https://api.example.test', credentialOrigin: 'https://api.example.test' } },
      }),
      { mode: 0o600 },
    );
    const result = await hb(['config', 'unset', 'apiUrl']);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('https://api.example.test');
    expect(result.stderr).toContain('gönderilmez');
    expect(result.stderr).toContain('hb login --profile default');
    expect(await readJson()).toEqual({
      version: 1,
      profiles: { default: { credentialOrigin: 'https://api.example.test' } },
    });
  });

  it('unset apiUrl stays quiet when the key is bound to the default origin', async () => {
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        profiles: { default: { apiUrl: 'https://api.example.test', credentialOrigin: 'https://api.hadronbox.tr' } },
      }),
      { mode: 0o600 },
    );
    const result = await hb(['config', 'unset', 'apiUrl']);
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain('gönderilmez');
  });

  it('does not write when the key is not stored', async () => {
    const result = await hb(['config', 'unset', 'lang', '--json']);
    expect(JSON.parse(result.stdout)).toEqual({ key: 'lang', removed: false, profile: 'default' });
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('file safety', () => {
  it('a corrupt config is CONFIG_INVALID (exit 1) and stays untouched', async () => {
    await writeFile(file, '{ not json', { mode: 0o600 });
    const result = await hb(['config', 'set', 'lang', 'en', '--json']);
    expect(result.code).toBe(ExitCode.GENERAL);
    expect(JSON.parse(result.stdout).error.code).toBe('CONFIG_INVALID');
    expect(await readFile(file, 'utf8')).toBe('{ not json');
  });

  it('an unknown lang in the file is CONFIG_INVALID', async () => {
    await writeFile(file, JSON.stringify({ version: 1, profiles: { default: { lang: 'de' } } }), { mode: 0o600 });
    const result = await hb(['config', 'get', '--json']);
    expect(result.code).toBe(ExitCode.GENERAL);
    expect(JSON.parse(result.stdout).error.code).toBe('CONFIG_INVALID');
  });

  it('a corrupt config does not break commands that do not use it', async () => {
    await writeFile(file, '{ not json', { mode: 0o600 });
    expect((await hb(['version'])).code).toBe(0);
  });

  it.skipIf(process.platform === 'win32')(
    'a symlinked config.json is refused and its target is never written',
    async () => {
      const target = path.join(dir, 'elsewhere.json');
      await writeFile(target, JSON.stringify({ version: 1, profiles: {} }), { mode: 0o600 });
      await symlink(target, file);
      const result = await hb(['config', 'set', 'lang', 'en', '--json']);
      expect(result.code).toBe(ExitCode.GENERAL);
      expect(JSON.parse(result.stdout).error.code).toBe('INSECURE_PATH');
      expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ version: 1, profiles: {} });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'tightens a config file that others could write to 0600 with a warning',
    async () => {
      await mkdir(dir, { recursive: true });
      await writeFile(file, JSON.stringify({ version: 1, profiles: {} }));
      await chmod(file, 0o666);
      const result = await hb(['config', 'set', 'lang', 'en']);
      expect(result.code).toBe(0);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(await readJson()).toEqual({ version: 1, profiles: { default: { lang: 'en' } } });
    },
  );
});

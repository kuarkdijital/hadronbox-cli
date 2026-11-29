import { stringValue } from '../args/parse';
import {
  apiOrigin,
  assertProfileName,
  DEFAULT_API_URL,
  DEFAULT_PROFILE,
  normalizeApiUrl,
  writeConfigFile,
  type ConfigFile,
  type ProfileSettings,
  type ResolvedConfig,
} from '../config/config';
import { cliError } from '../errors/cli-error';
import { renderFields } from '../format';
import { DEFAULT_LANG, isLang, LANGS, type Lang, type Localized } from '../i18n';
import type { JsonObject } from '../json';
import type { CommandContext, CommandSpec } from './types';

/**
 * `hb config get|set|unset`: the non-secret settings in `config.json`. Credentials are never readable or writable
 * here (that is `hb login` / `hb logout`). Writes go through {@link writeConfigFile}: validated first, then an
 * atomic 0600 write (temp file, fsync, rename; a symlink or foreign owner is refused).
 *
 * - `apiUrl` and `lang` belong to a profile (`--profile`, else the active one),
 * - `profile` is the active profile (the global `activeProfile`).
 */
const CONFIG_KEYS = ['apiUrl', 'lang', 'profile'] as const;
type ConfigKey = (typeof CONFIG_KEYS)[number];

/** Spellings accepted besides the canonical key (the README of an earlier version used `api-url`). */
const KEY_ALIASES: Readonly<Record<string, ConfigKey>> = {
  apiurl: 'apiUrl',
  'api-url': 'apiUrl',
  api_url: 'apiUrl',
  lang: 'lang',
  language: 'lang',
  profile: 'profile',
  'active-profile': 'profile',
  activeprofile: 'profile',
};

function parseKey(raw: string): ConfigKey {
  const key = KEY_ALIASES[raw.trim().toLowerCase()];
  if (key === undefined) throw cliError('UNKNOWN_CONFIG_KEY', { key: raw, allowed: CONFIG_KEYS.join(', ') });
  return key;
}

function requirePositional(ctx: CommandContext, index: number, name: string): string {
  const value = ctx.args.positionals[index];
  if (value === undefined) throw cliError('MISSING_ARGUMENT', { name });
  return value;
}

function parseValue(key: ConfigKey, raw: string): string {
  switch (key) {
    case 'apiUrl':
      return normalizeApiUrl(raw);
    case 'lang': {
      const value = raw.trim().toLowerCase();
      if (!isLang(value)) throw cliError('INVALID_CONFIG_VALUE', { key, value: raw, allowed: LANGS.join(', ') });
      return value;
    }
    case 'profile':
      return assertProfileName(raw.trim());
  }
}

type LangSource = 'flag' | 'env' | 'profile' | 'default';

function langSource(ctx: CommandContext, profile: ProfileSettings | undefined): LangSource {
  if (isLang(stringValue(ctx.args.values, 'lang'))) return 'flag';
  if (isLang(ctx.env.HADRONBOX_LANG)) return 'env';
  if (profile?.lang !== undefined) return 'profile';
  return 'default';
}

interface Setting {
  readonly key: ConfigKey;
  /** What the CLI uses right now. */
  readonly value: string;
  /** Where that value comes from. */
  readonly source: string;
  /** The value written in config.json (null = not set there). */
  readonly stored: string | null;
}

function readSetting(ctx: CommandContext, config: ResolvedConfig, key: ConfigKey): Setting {
  const profile = config.file.profiles[config.profile];
  switch (key) {
    case 'apiUrl':
      return {
        key,
        value: config.apiUrl,
        source: config.apiUrlSource,
        stored: profile?.apiUrl === undefined ? null : normalizeApiUrl(profile.apiUrl),
      };
    case 'lang':
      return { key, value: ctx.lang, source: langSource(ctx, profile), stored: profile?.lang ?? null };
    case 'profile':
      return {
        key,
        value: config.profile,
        source: profileSource(ctx, config),
        stored: config.file.activeProfile ?? null,
      };
  }
}

function profileSource(ctx: CommandContext, config: ResolvedConfig): string {
  if (stringValue(ctx.args.values, 'profile') !== undefined) return 'flag';
  if ((ctx.env.HADRONBOX_PROFILE ?? '') !== '') return 'env';
  return config.file.activeProfile === undefined ? 'default' : 'profile';
}

function settingJson(setting: Setting): JsonObject {
  return { key: setting.key, value: setting.value, source: setting.source, stored: setting.stored };
}

function sourceLabel(source: string, lang: Lang): string {
  const labels: Readonly<Record<string, Localized>> = {
    flag: { tr: 'komut satırı seçeneği', en: 'command-line option' },
    env: { tr: 'ortam değişkeni', en: 'environment variable' },
    profile: { tr: 'config.json', en: 'config.json' },
    default: { tr: 'varsayılan', en: 'default' },
  };
  return (labels[source] ?? { tr: source, en: source })[lang];
}

/** Environment variable that overrides a key for this run, when it is set. */
function overridingVariable(ctx: CommandContext, key: ConfigKey): string | undefined {
  const name = key === 'apiUrl' ? 'HADRONBOX_API_URL' : key === 'lang' ? 'HADRONBOX_LANG' : 'HADRONBOX_PROFILE';
  return (ctx.env[name] ?? '') === '' ? undefined : name;
}

function withProfileSettings(
  file: ConfigFile,
  profile: string,
  next: (current: ProfileSettings) => ProfileSettings,
): ConfigFile {
  const updated = next(file.profiles[profile] ?? {});
  const profiles: Record<string, ProfileSettings> = { ...file.profiles };
  if (Object.keys(updated).length === 0) delete profiles[profile];
  else profiles[profile] = updated;
  return file.activeProfile === undefined
    ? { version: 1, profiles }
    : { version: 1, activeProfile: file.activeProfile, profiles };
}

function withActiveProfile(file: ConfigFile, profile: string | undefined): ConfigFile {
  return profile === undefined
    ? { version: 1, profiles: file.profiles }
    : { version: 1, activeProfile: profile, profiles: file.profiles };
}

async function save(ctx: CommandContext, config: ResolvedConfig, next: ConfigFile): Promise<void> {
  await writeConfigFile(config.paths.configFile, next, (message) => ctx.out.warn(message[ctx.lang]));
}

/** A stored key is only sent to the origin it was verified against; tell the user when a new address breaks that. */
function warnOnOriginChange(ctx: CommandContext, config: ResolvedConfig, newUrl: string): void {
  const profile = config.file.profiles[config.profile];
  const bound = profile?.credentialOrigin ?? apiOrigin(DEFAULT_API_URL);
  const target = apiOrigin(newUrl);
  if (bound === target) return;
  ctx.out.warn(
    ctx.lang === 'tr'
      ? `Bu profilin kayıtlı anahtarı ${bound} için doğrulanmıştı; ${target} adresine gönderilmez. Anahtarı yeniden kaydetmek için: hb login --profile ${config.profile}`
      : `The stored key of this profile was verified for ${bound}; it is not sent to ${target}. To store a key again: hb login --profile ${config.profile}`,
  );
}

function warnOnOverride(ctx: CommandContext, key: ConfigKey): void {
  const variable = overridingVariable(ctx, key);
  if (variable === undefined) return;
  ctx.out.warn(
    ctx.lang === 'tr'
      ? `${variable} tanımlı; bu çalıştırmada kaydedilen değer yerine o kullanılır.`
      : `${variable} is set; it is used instead of the stored value in this run.`,
  );
}

const getCommand: CommandSpec = {
  name: 'get',
  summary: {
    tr: 'Bir ayarın geçerli değerini yazar (ayar verilmezse hepsini)',
    en: 'Print the effective value of a setting (all of them without a key)',
  },
  usage: 'config get [apiUrl|lang|profile]',
  examples: ['hb config get', 'hb config get apiUrl', 'hb config get lang --json'],
  notes: {
    tr: 'Değer komutun şu an kullanacağı değerdir (komut satırı > ortam değişkeni > config.json > varsayılan); --json kaynağı da verir.',
    en: 'The value is what the CLI uses right now (option > environment variable > config.json > default); --json also gives the source.',
  },
  maxPositionals: 1,
  async run(ctx) {
    const config = await ctx.services.config();
    const keyArg = ctx.args.positionals[0];
    if (keyArg !== undefined) {
      const setting = readSetting(ctx, config, parseKey(keyArg));
      ctx.out.result(setting.value, settingJson(setting));
      return;
    }
    const settings = CONFIG_KEYS.map((key) => readSetting(ctx, config, key));
    const human = renderFields(
      settings.map((s) => [s.key, `${s.value} (${sourceLabel(s.source, ctx.lang)})`] as const),
    );
    ctx.out.result(human, {
      profile: config.profile,
      settings: settings.map(settingJson),
    });
  },
};

const setCommand: CommandSpec = {
  name: 'set',
  summary: {
    tr: 'Bir ayarı doğrulayıp config.json’a yazar (apiUrl, lang: profile ait; profile: etkin profil)',
    en: 'Validate a setting and write it to config.json (apiUrl, lang: per profile; profile: the active profile)',
  },
  usage: 'config set <apiUrl|lang|profile> <değer>',
  examples: [
    'hb config set apiUrl https://api.hadronbox.tr',
    'hb config set lang en',
    'hb config set apiUrl http://127.0.0.1:3000 --profile dev',
    'hb config set profile dev',
  ],
  notes: {
    tr: 'apiUrl https:// ile başlamalı (http:// yalnız localhost için). Dosya 0600 izinle ve atomik yazılır; API anahtarı bu komutla okunamaz veya yazılamaz.',
    en: 'apiUrl must start with https:// (http:// only for localhost). The file is written atomically with mode 0600; API keys can be neither read nor written by this command.',
  },
  maxPositionals: 2,
  async run(ctx) {
    const key = parseKey(requirePositional(ctx, 0, '<ayar>'));
    const raw = requirePositional(ctx, 1, ctx.lang === 'tr' ? '<değer>' : '<value>');
    const value = parseValue(key, raw);
    const config = await ctx.services.config();

    let next: ConfigFile;
    if (key === 'profile') {
      next = withActiveProfile(config.file, value);
    } else if (key === 'apiUrl') {
      warnOnOriginChange(ctx, config, value);
      next = withProfileSettings(config.file, config.profile, (current) => ({ ...current, apiUrl: value }));
    } else {
      next = withProfileSettings(config.file, config.profile, (current) => ({ ...current, lang: value as Lang }));
    }
    await save(ctx, config, next);
    warnOnOverride(ctx, key);

    const tr = ctx.lang === 'tr';
    const scope = key === 'profile' ? '' : tr ? ` (profil: ${config.profile})` : ` (profile: ${config.profile})`;
    ctx.out.result(`${key} = ${value}${scope}`, {
      key,
      value,
      ...(key === 'profile' ? {} : { profile: config.profile }),
      file: config.paths.configFile,
    });
  },
};

const unsetCommand: CommandSpec = {
  name: 'unset',
  summary: {
    tr: 'Bir ayarı config.json’dan siler (varsayılana döner)',
    en: 'Remove a setting from config.json (back to the default)',
  },
  usage: 'config unset <apiUrl|lang|profile>',
  examples: ['hb config unset apiUrl', 'hb config unset lang --profile ci'],
  maxPositionals: 1,
  async run(ctx) {
    const key = parseKey(requirePositional(ctx, 0, '<ayar>'));
    const config = await ctx.services.config();
    const stored = readSetting(ctx, config, key).stored;
    let next: ConfigFile;
    if (key === 'profile') {
      next = withActiveProfile(config.file, undefined);
    } else {
      next = withProfileSettings(config.file, config.profile, (current) => {
        const copy: { apiUrl?: string; lang?: Lang; credentialOrigin?: string } = { ...current };
        delete copy[key];
        return copy;
      });
    }
    const removed = stored !== null;
    // Back to the default address — same credential-origin warning as `config set apiUrl`.
    if (removed && key === 'apiUrl') warnOnOriginChange(ctx, config, DEFAULT_API_URL);
    if (removed) await save(ctx, config, next);
    const tr = ctx.lang === 'tr';
    const fallback = key === 'apiUrl' ? DEFAULT_API_URL : key === 'lang' ? DEFAULT_LANG : DEFAULT_PROFILE;
    const human = removed
      ? tr
        ? `${key} silindi; varsayılan: ${fallback}`
        : `${key} removed; default: ${fallback}`
      : tr
        ? `${key} zaten config.json’da yok.`
        : `${key} is not set in config.json.`;
    ctx.out.result(human, { key, removed, ...(key === 'profile' ? {} : { profile: config.profile }) });
  },
};

export const configCommand: CommandSpec = {
  name: 'config',
  summary: {
    tr: 'Yapılandırma ayarları (get, set, unset: apiUrl, lang, profile)',
    en: 'Configuration settings (get, set, unset: apiUrl, lang, profile)',
  },
  usage: 'config <alt komut> [ayar] [değer]',
  examples: ['hb config get', 'hb config set lang en', 'hb config unset apiUrl'],
  notes: {
    tr: 'Yalnız gizli olmayan ayarlar. HADRONBOX_API_URL, HADRONBOX_LANG ve HADRONBOX_PROFILE ortam değişkenleri ile --lang/--profile seçenekleri config.json’un önüne geçer.',
    en: 'Non-secret settings only. The HADRONBOX_API_URL, HADRONBOX_LANG and HADRONBOX_PROFILE environment variables and the --lang/--profile options take precedence over config.json.',
  },
  subcommands: [getCommand, setCommand, unsetCommand],
};

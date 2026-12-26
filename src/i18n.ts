import { stripControlChars } from './redact';

/** CLI message language. Turkish is the default; `--lang en` or `HADRONBOX_LANG=en` switches. */
export const LANGS = ['tr', 'en'] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = 'tr';

export interface Localized {
  readonly tr: string;
  readonly en: string;
}

export type MessageParams = Readonly<Record<string, string | number>>;

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && (LANGS as readonly string[]).includes(value);
}

/**
 * Replaces `{name}` placeholders; unknown placeholders are left as they are. Values usually come from the command
 * line or the server, so control/bidi characters are stripped from them.
 */
export function interpolate(template: string, params: MessageParams = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : stripControlChars(String(value));
  });
}

export function localize(text: Localized, params?: MessageParams): Localized {
  return { tr: interpolate(text.tr, params), en: interpolate(text.en, params) };
}

/**
 * English names of the placeholders the Turkish usage lines and option value names use (`<ad>`, `[seçenekler]`).
 * The commands themselves, option names and example lines are the same in both languages; only these placeholders
 * differ, so one table serves every usage line and `valueName` instead of a second string per command.
 */
const PLACEHOLDER_EN: Readonly<Record<string, string>> = {
  ad: 'name',
  'alt komut': 'subcommand',
  argüman: 'argument',
  araç: 'tool',
  ayar: 'setting',
  bayt: 'bytes',
  dakika: 'minutes',
  dizin: 'directory',
  dosya: 'file',
  durum: 'status',
  grup: 'group',
  hedef: 'destination',
  iş: 'job',
  kaynak: 'source',
  kimlik: 'id',
  kod: 'code',
  komut: 'command',
  makine: 'machine',
  metin: 'text',
  'ön ek': 'prefix',
  'parmak izi': 'fingerprint',
  sağlayıcı: 'provider',
  seçenekler: 'options',
  servis: 'service',
  sn: 'seconds',
  değer: 'value',
  yüzde: 'percent',
  'yeni-ad': 'new-name',
};

/** A usage line or option value name in the given language (Turkish stays as written). */
export function localizePlaceholders(text: string, lang: Lang): string {
  if (lang === 'tr') return text;
  const words = Object.keys(PLACEHOLDER_EN).join('|');
  const pattern = new RegExp(`(?<=[<\\[|])(${words})(?=[>\\]|]|\\.\\.\\.|…)`, 'g');
  return text.replace(pattern, (word) => PLACEHOLDER_EN[word] ?? word);
}

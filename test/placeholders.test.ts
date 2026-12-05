import { describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { renderCommandHelp, commandJson } from '../src/commands/help-text';
import type { CommandSpec } from '../src/commands/types';
import { localizePlaceholders } from '../src/i18n';

/** Usage lines and option value names carry Turkish placeholders (`<ad>`); the English help shows English ones. */
const TURKISH_LETTERS = /[çğıöşüÇĞİÖŞÜ]/;
const TURKISH_PLACEHOLDERS =
  /[<[|](ad|komut|kaynak|hedef|makine|araç|dakika|sn|durum|kod|metin|değer|ayar|bayt|dizin|servis|seçenekler|alt komut|argüman)[>\]|.…]/;

const walk = (commands: readonly CommandSpec[]): CommandSpec[] =>
  commands.flatMap((c) => [c, ...walk(c.subcommands ?? [])]);

describe('localizePlaceholders', () => {
  it('Turkish stays as written; English renames the placeholders only', () => {
    const usage =
      'machines create [ad] [--template <kod>] [--from-snapshot <id|ad>] [--idle-timeout <dakika>] [--tool <araç>]...';
    expect(localizePlaceholders(usage, 'tr')).toBe(usage);
    expect(localizePlaceholders(usage, 'en')).toBe(
      'machines create [name] [--template <code>] [--from-snapshot <id|name>] [--idle-timeout <minutes>] [--tool <tool>]...',
    );
    expect(localizePlaceholders('exec <ad> [--timeout <sn>] -- <komut> [argüman...]', 'en')).toBe(
      'exec <name> [--timeout <seconds>] -- <command> [argument...]',
    );
    expect(localizePlaceholders('config <alt komut> [ayar] [değer]', 'en')).toBe(
      'config <subcommand> [setting] [value]',
    );
    expect(localizePlaceholders('help [komut…]', 'en')).toBe('help [command…]');
    expect(localizePlaceholders('config get [apiUrl|lang|profile]', 'en')).toBe('config get [apiUrl|lang|profile]');
    // Command and option names are never touched.
    expect(localizePlaceholders('ports expose <ad> <port> [--label <metin>]', 'en')).toBe(
      'ports expose <name> <port> [--label <text>]',
    );
  });

  it('no command in the English help (text and JSON) shows a Turkish placeholder or Turkish letters in its usage', () => {
    for (const command of walk(COMMANDS)) {
      const help = renderCommandHelp([command], 'en');
      const usageLines = help
        .split('\n')
        .filter((line) => line.startsWith('  hb ') || /^\s*(-\w, )?--[\w-]+ </.test(line));
      for (const line of usageLines) {
        expect(line, `${command.name}: ${line}`).not.toMatch(TURKISH_PLACEHOLDERS);
      }
      const json = commandJson(command, 'en') as { usage: string };
      expect(json.usage, command.name).not.toMatch(TURKISH_LETTERS);
      expect(json.usage, command.name).not.toMatch(TURKISH_PLACEHOLDERS);
    }
  });

  it('the Turkish help keeps the Turkish placeholders', () => {
    const create = walk(COMMANDS).find((c) => c.usage.startsWith('machines create'));
    expect(create).toBeDefined();
    expect(renderCommandHelp([create!], 'tr')).toContain('--idle-timeout <dakika>');
    expect(renderCommandHelp([create!], 'en')).toContain('--idle-timeout <minutes>');
  });

  it('whoami says "package", not "plan", in English', () => {
    const whoami = walk(COMMANDS).find((c) => c.name === 'whoami');
    expect(whoami?.summary.en).toBe('Show who you are, your package and quota');
  });
});

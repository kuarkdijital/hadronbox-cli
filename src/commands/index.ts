import { AUTH_COMMANDS } from './auth';
import { configCommand } from './config';
import { execCommand } from './exec';
import { helpCommand } from './help';
import { MACHINE_SHORTCUTS, machinesCommand } from './machines';
import { portsCommand } from './ports';
import type { CommandSpec } from './types';
import { versionCommand } from './version';

/**
 * Command registry. Order is the order shown in `hb --help`. Machine subcommands are also reachable at the top level
 * (`hb ls`, `hb rm web`; hidden shortcuts). Also exec and ports; sh, snapshots and cp are not in the CLI yet.
 */
export const COMMANDS: readonly CommandSpec[] = [
  ...AUTH_COMMANDS,
  machinesCommand,
  execCommand,
  portsCommand,
  configCommand,
  helpCommand,
  versionCommand,
  ...MACHINE_SHORTCUTS,
];

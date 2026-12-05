import { AUTH_COMMANDS } from './auth';
import { configCommand } from './config';
import { cpCommand } from './cp';
import { diskCommand } from './disk';
import { creditsCommand } from './credits';
import { execCommand } from './exec';
import { helpCommand } from './help';
import { MACHINE_SHORTCUTS, machinesCommand } from './machines';
import { portsCommand } from './ports';
import { shCommand } from './sh';
import { snapshotsCommand } from './snapshots';
import { servicesCommand } from './services';
import { toolsCommand } from './tools';
import type { CommandSpec } from './types';
import { versionCommand } from './version';

/**
 * Command registry. Order is the order shown in `hb --help`. Machine subcommands are also reachable at the top level
 * (`hb ls`, `hb rm web`; hidden shortcuts). Also exec, sh, cp, ports, snapshots and tools.
 */
export const COMMANDS: readonly CommandSpec[] = [
  ...AUTH_COMMANDS,
  machinesCommand,
  execCommand,
  shCommand,
  cpCommand,
  portsCommand,
  snapshotsCommand,
  creditsCommand,
  diskCommand,
  toolsCommand,
  servicesCommand,
  configCommand,
  helpCommand,
  versionCommand,
  ...MACHINE_SHORTCUTS,
];

import { AUTH_COMMANDS } from './auth';
import { configCommand } from './config';
import { connectCommand, connectionsCommand, disconnectCommand } from './connections';
import { cpCommand } from './cp';
import { diskCommand } from './disk';
import { creditsCommand } from './credits';
import { execCommand } from './exec';
import { helpCommand } from './help';
import { MACHINE_SHORTCUTS, machinesCommand } from './machines';
import { portsCommand } from './ports';
import { runCommand, runsCommand } from './runs';
import { shCommand } from './sh';
import { snapshotsCommand } from './snapshots';
import { sshCommand, sshProxyCommand } from './ssh';
import { sshConfigCommand } from './ssh-config';
import { sshKeysCommand } from './ssh-keys';
import { schedulesCommand } from './schedules';
import { servicesCommand } from './services';
import { toolsCommand } from './tools';
import type { CommandSpec } from './types';
import { versionCommand } from './version';

/**
 * Command registry. Order is the order shown in `hb --help`. Machine subcommands are also reachable at the top level
 * (`hb ls`, `hb rm web`; hidden shortcuts). Also exec, sh, ssh (ssh, ssh-config, ssh-keys, ssh-proxy), cp, run / runs
 * (agent runs), ports, snapshots, tools and connections (connect / connections / disconnect).
 */
export const COMMANDS: readonly CommandSpec[] = [
  ...AUTH_COMMANDS,
  machinesCommand,
  execCommand,
  shCommand,
  sshCommand,
  sshConfigCommand,
  sshKeysCommand,
  sshProxyCommand,
  cpCommand,
  runCommand,
  runsCommand,
  portsCommand,
  snapshotsCommand,
  creditsCommand,
  diskCommand,
  toolsCommand,
  servicesCommand,
  schedulesCommand,
  connectCommand,
  connectionsCommand,
  disconnectCommand,
  configCommand,
  helpCommand,
  versionCommand,
  ...MACHINE_SHORTCUTS,
];

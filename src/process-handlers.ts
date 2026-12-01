import type { Cli } from './main';

/** The subset of `process` the handlers need (an EventEmitter in tests). */
export interface ProcessEvents {
  once(event: 'SIGINT', listener: () => void): unknown;
  on(event: 'uncaughtException', listener: (error: Error) => void): unknown;
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
}

/**
 * Last-resort exits. All of them go through the run's Cli, so with `--json` stdout still gets exactly one valid
 * JSON document (`INTERRUPTED` → 130, `INTERNAL` → 1) and debug stacks are redacted. SIGINT during a remote command
 * (exec) also ends here (exit 130), after the command's registered cleanup (ctx.onInterrupt: hb exec asks the API to
 * stop the remote process; bounded, best effort). The handler is `once`: a second Ctrl+C kills the CLI at once.
 */
export function installProcessHandlers(proc: ProcessEvents, cli: Cli, exit: (code: number) => void): void {
  proc.once('SIGINT', () => {
    const cleanup = cli.interruptCleanup();
    if (cleanup === null) {
      exit(cli.interrupt());
      return;
    }
    void cleanup.then(() => exit(cli.interrupt()));
  });
  proc.on('uncaughtException', (error) => {
    exit(cli.fail(error));
  });
  proc.on('unhandledRejection', (reason) => {
    exit(cli.fail(reason));
  });
}

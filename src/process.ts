import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';

/** Process groups are how a run is ended with everything it started. Windows, where only the tests run, has none. */
const GROUPS = process.platform !== 'win32';

interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Ended and rejected with `idleMessage` after this long without any output; never when left out */
  idleMs?: number;
  idleMessage?: string;
  /** Ended and rejected with the signal's reason when aborted */
  signal?: AbortSignal;
  /** Hears every line of output, without colour codes */
  onLine?: (line: string) => void;
  /** Rejects with `ProcessFailed` on a non-zero exit code */
  check?: boolean;
}

/** A command that ended with a non-zero exit code. */
export class ProcessFailed extends Error {
  constructor(
    command: string,
    readonly code: number | null,
    /** Everything it printed */
    readonly output: string,
  ) {
    super(`${path.basename(command)} failed (exit code ${code}): ${output.split('\n').at(-1) || 'no output'}`);
  }
}

/**
 * Runs a command and resolves with its output lines. A process that falls silent for `idleMs`, or
 * whose `signal` is aborted, is ended, the one way for both: with everything it started. The
 * command runs in a process group of its own and the whole group is killed, since a script such as
 * `steamcmd.sh` runs its binary as a child that would outlive the script, hold the output open and
 * overlap with the next run. The promise settles only once the output is closed, which is once
 * nothing of the run is left.
 */
export function runProcess(command: string, args: string[], options: ProcessOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const { signal } = options;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const lines: string[] = [];
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'], detached: GROUPS });
    /** Why the run was ended, once it was */
    let ended: { reason: unknown } | undefined;
    const end = (reason: unknown) => {
      ended ??= { reason };
      try {
        if (GROUPS && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Nothing of it is left to end.
      }
    };
    const abort = () => end(signal?.reason);
    const timer = options.idleMs === undefined ? undefined : setTimeout(() => end(new Error(options.idleMessage)), options.idleMs);
    const settled = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    signal?.addEventListener('abort', abort);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', () => timer?.refresh());
      readline.createInterface({ input: stream }).on('line', (raw) => {
        const line = raw.replace(/\x1b\[[0-9;]*m/g, '');
        lines.push(line);
        options.onLine?.(line);
      });
    }
    child.once('error', (error) => {
      settled();
      reject(error);
    });
    child.once('close', (code) => {
      settled();
      if (ended) reject(ended.reason);
      else if (options.check && code !== 0) reject(new ProcessFailed(command, code, lines.join('\n')));
      else resolve(lines.join('\n'));
    });
  });
}

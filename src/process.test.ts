import { describe, expect, it } from 'vitest';
import { runProcess } from './process.js';

describe('runProcess', () => {
  const node = (code: string) => ['-e', code];
  const options = { idleMs: 300, idleMessage: 'silent too long' };

  it('kills a process that stays silent, but not one that keeps talking or one without a limit', async () => {
    await expect(runProcess(process.execPath, node("setTimeout(() => console.log('late'), 600)"), {})).resolves.toBe('late');
    await expect(runProcess(process.execPath, node('setInterval(() => {}, 1000)'), options)).rejects.toThrow('silent too long');
    // Talking longer than the limit in all, never silent for long: the limit leaves room for Node to
    // start while the other test files run.
    const talking = "let n = 0; const t = setInterval(() => { console.log('tick ' + n); if (++n === 8) clearInterval(t); }, 200)";
    await expect(runProcess(process.execPath, node(talking), { ...options, idleMs: 1_000 })).resolves.toBe(
      Array.from({ length: 8 }, (_, n) => `tick ${n}`).join('\n'),
    );
  });

  it('ends an aborted process and rejects with the reason, and does not start one aborted before', async () => {
    const stop = new AbortController();
    const started = runProcess(process.execPath, node("console.log('up'); setInterval(() => {}, 1000)"), {
      ...options,
      idleMs: 60_000,
      signal: stop.signal,
      onLine: () => stop.abort(new Error('taken over')),
    });
    await expect(started).rejects.toThrow('taken over');
    await expect(runProcess(process.execPath, node("console.log('never')"), { ...options, signal: stop.signal })).rejects.toThrow('taken over');
  });

  // steamcmd.sh runs the SteamCMD binary as a child, like this script its `sleep`. Ending only the
  // script would leave the child running and the output open, so the run would never settle.
  it.skipIf(process.platform === 'win32')('ends a process with everything it started, when it stays silent and when it is aborted', async () => {
    const script = ['-c', 'echo up; sleep 600; echo done'];
    await expect(runProcess('sh', script, options)).rejects.toThrow('silent too long');
    const stop = new AbortController();
    const aborted = runProcess('sh', script, { ...options, idleMs: 60_000, signal: stop.signal, onLine: () => stop.abort(new Error('taken over')) });
    await expect(aborted).rejects.toThrow('taken over');
  });

  it('rejects on a non-zero exit code when asked to check it', async () => {
    await expect(runProcess(process.execPath, node("console.log('bad'); process.exit(3)"), { ...options, check: true })).rejects.toThrow('exit code 3');
    await expect(runProcess(process.execPath, node('process.exit(3)'), options)).resolves.toBe('');
    await expect(runProcess(process.execPath, node('process.exit(3)'), { check: true })).rejects.toThrow('exit code 3): no output');
  });
});

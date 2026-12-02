// Helpers shared by the test files; not part of the build (see tsconfig.build.json).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach } from 'vitest';
import { scanTar } from './archives.js';
import type { Downtime, StoppedTask } from './server/controller.js';

const created: string[] = [];
// Each test file loads this module afresh, so this removes what that file created once it is done.
afterAll(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A new empty folder, removed after the test file. */
export function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
  created.push(dir);
  return dir;
}

/** Lets every pending promise chain run, for code that runs on in the background without a timer. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The entry names of a `.tar.gz`, in their order. */
export async function entriesOf(archive: string): Promise<string[]> {
  const entries: string[] = [];
  await scanTar(archive, (entry) => void entries.push(entry.path));
  return entries;
}

/** A path for a file in a new temp folder; the file itself does not exist yet. */
export const tempFile = (name: string) => path.join(tempDir(), name);

/**
 * A temp folder that is new for every test of the calling file, with helpers for the files in it.
 * Paths are relative to the folder.
 */
export function testFolder() {
  let root = '';
  beforeEach(() => {
    root = tempDir();
  });
  const at = (file = '') => path.join(root, file);
  return {
    at,
    put(file: string, content: string | Buffer): void {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), content);
    },
    text: (file: string) => fs.readFileSync(at(file), 'utf8'),
    exists: (file: string) => fs.existsSync(at(file)),
  };
}

/** A mission's cfgeconomycore.xml: one registered folder, `extra` with `Cars.xml`, and comments to keep. */
export const ECONOMY_CORE = `<?xml version="1.0" encoding="UTF-8"?>
<economycore>
\t<classes>
\t\t<rootclass name="Inventory_Base" /> <!-- keep me -->
\t</classes>
\t<!-- <ce folder="disabled"><file name="x.xml" type="types" /></ce> -->
\t<ce folder="extra">
\t\t<file name="Cars.xml" type="types" />
\t</ce>
</economycore>
`;

/** A types.xml with a loot type of each name. */
export const typesXml = (...names: string[]) => `<types>\n${names.map((name) => `<type name="${name}"><nominal>1</nominal></type>`).join('\n')}\n</types>`;

/**
 * The game server as backups and config packages see it: runs the task like the controller does,
 * stopping a running game and starting it again after success, or after a failure before the task
 * began to change anything. `steps` lists what happened, `changing` where the changes began.
 */
export class FakeServer implements Downtime {
  readonly steps: string[] = [];

  constructor(
    public running: boolean,
    readonly cleanEnd = true,
  ) {}

  async whileStopped(operation: string, task: StoppedTask): Promise<void> {
    const wasRunning = this.running;
    if (wasRunning) this.steps.push('stop');
    this.running = false;
    this.steps.push(operation);
    const start = () => {
      if (!wasRunning) return;
      this.steps.push('start');
      this.running = true;
    };
    let changing = false;
    try {
      await task(() => {
        changing = true;
        this.steps.push('changing');
      });
    } catch (error) {
      if (!changing) start();
      throw error;
    }
    start();
  }
}

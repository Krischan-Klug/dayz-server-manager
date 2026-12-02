import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './atomic.js';
import { messageOf } from './shared/format.js';

/**
 * A JSON lines file that holds a bounded set of entries, such as the newest events. Each new entry
 * is appended; once the file has grown to twice the entries kept, or after a failed write, it is
 * rewritten atomically with only the kept ones. Writing never throws: the callers run where a full
 * disk must not stop the real work. A lasting failure is reported once.
 */
export class JsonLinesFile<T> {
  /** Lines in the file, kept or not */
  private lines = 0;
  /** Whether the last write failed: the file then misses entries */
  private failing = false;

  constructor(
    private readonly file: string,
    /** Hears the first failure of a series */
    private readonly onFailure: (message: string) => void,
  ) {}

  /** The entries `parse` accepts, in file order. Broken lines and those `parse` returns null for are left out. */
  read(parse: (value: unknown) => T | null): T[] {
    if (!fs.existsSync(this.file)) return [];
    const lines = fs.readFileSync(this.file, 'utf8').split('\n').filter((line) => line.trim());
    this.lines = lines.length;
    return lines.flatMap((line) => {
      try {
        const entry = parse(JSON.parse(line));
        return entry === null ? [] : [entry];
      } catch {
        return [];
      }
    });
  }

  /** Appends `entry`, the newest of `kept`, or writes `kept` whole when the file is due for it. */
  append(entry: T, kept: readonly T[]): void {
    try {
      if (this.failing || this.lines >= 2 * kept.length) {
        writeAtomic(this.file, kept.map((item) => `${JSON.stringify(item)}\n`).join(''));
        this.lines = kept.length;
      } else {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.appendFileSync(this.file, `${JSON.stringify(entry)}\n`);
        this.lines++;
      }
      this.failing = false;
    } catch (error) {
      if (!this.failing) this.onFailure(messageOf(error));
      this.failing = true;
    }
  }
}

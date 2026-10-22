import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** dev/.data, shared by every stand-in. Git-ignored. */
export const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../.data");

/**
 * JSON state persisted to one file, written atomically (tmp + rename) on every save so a Ctrl-C
 * never leaves a half-written file. `path: null` keeps state in memory only (tests).
 */
export class JsonStore<T> {
  private state: T;

  constructor(
    private readonly path: string | null,
    private readonly initial: () => T,
    parse: (raw: unknown) => T,
  ) {
    this.state = path ? load(path, initial, parse) : initial();
  }

  get(): T {
    return this.state;
  }

  /** Mutates via `fn` and persists. Returns what `fn` returns. */
  update<R>(fn: (s: T) => R): R {
    const r = fn(this.state);
    this.save();
    return r;
  }

  reset(): T {
    this.state = this.initial();
    this.save();
    return this.state;
  }

  private save(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.path);
  }
}

function load<T>(path: string, initial: () => T, parse: (raw: unknown) => T): T {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return initial();
    throw err;
  }
  // A corrupt or outdated file is a loud error, not a silent reset: delete it to start fresh.
  try {
    return parse(JSON.parse(raw));
  } catch (err) {
    throw new Error(`State file ${path} is invalid (${String(err)}). Delete it to start fresh.`);
  }
}

export function dataFile(name: string): string {
  return join(process.env.PAGERLESS_DEV_DATA ?? DATA_DIR, name);
}

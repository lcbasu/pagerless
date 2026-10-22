import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

/** Everything connect does to the outside world, injected so tests drive it without a terminal or network. */

export interface Term {
  readonly interactive: boolean;
  readonly color: boolean;
  out(text: string): void;
  err(text: string): void;
  confirm(question: string, def: boolean): Promise<boolean>;
  /** Hidden input (a token the person pastes). Never echoed. */
  secret(question: string): Promise<string>;
  open(url: string): Promise<boolean>;
}

export type RunResult = { code: number; stdout: string; stderr: string };

export interface Runner {
  /** Runs a command with piped stdio (never inherited), so nothing it prints reaches the terminal unseen. */
  run(cmd: string, args: string[], o?: { cwd?: string; input?: string }): Promise<RunResult>;
  has(cmd: string): Promise<boolean>;
}

export interface Files {
  write(path: string, text: string, o?: { mode?: number }): void;
  read(path: string): string | null;
}

/**
 * Wraps a Term so no secret it has been told about can be printed, whatever the caller passes in
 * (an error message that quotes a command's output, a URL, a debug line).
 */
export function redacting(term: Term): Term & { hide(secret: string): void } {
  const secrets = new Set<string>();
  const scrub = (s: string) => {
    let out = s;
    for (const k of secrets) out = out.split(k).join("[key hidden]");
    return out;
  };
  return {
    get interactive() {
      return term.interactive;
    },
    get color() {
      return term.color;
    },
    hide: (s) => {
      if (s.length >= 8) secrets.add(s);
    },
    out: (t) => term.out(scrub(t)),
    err: (t) => term.err(scrub(t)),
    confirm: (q, d) => term.confirm(scrub(q), d),
    secret: (q) => term.secret(scrub(q)),
    open: (u) => term.open(u),
  };
}

// ------------------------------------------------------------------ Node implementations

export function nodeTerm(o: { color?: boolean } = {}): Term {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const ask = (q: string, hidden: boolean) =>
    new Promise<string>((resolve) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: interactive });
      if (hidden && interactive) {
        // Swallow the echo: readline writes keystrokes through _writeToOutput.
        const r = rl as unknown as { _writeToOutput: (s: string) => void };
        r._writeToOutput = (s: string) => {
          if (s.includes(q)) process.stdout.write(s);
        };
      }
      rl.question(q, (answer) => {
        rl.close();
        if (hidden && interactive) process.stdout.write("\n");
        resolve(answer.trim());
      });
    });
  return {
    interactive,
    color: o.color ?? (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR),
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    async confirm(q, def) {
      if (!interactive) return def;
      const a = (await ask(`${q} ${def ? "[Y/n]" : "[y/N]"} `, false)).toLowerCase();
      return a === "" ? def : a === "y" || a === "yes";
    },
    secret: (q) => (interactive ? ask(q, true) : Promise.resolve("")),
    async open(url) {
      const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
      const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
      return new Promise((resolve) => {
        const p = spawn(cmd, args, { stdio: "ignore", detached: true });
        p.on("error", () => resolve(false));
        p.on("spawn", () => {
          p.unref();
          resolve(true);
        });
      });
    },
  };
}

export const nodeRunner: Runner = {
  run(cmd, args, o = {}) {
    return new Promise((resolve) => {
      const p = spawn(cmd, args, { cwd: o.cwd, stdio: ["pipe", "pipe", "pipe"], shell: process.platform === "win32" });
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (d: Buffer) => {
        stdout += d.toString();
      });
      p.stderr.on("data", (d: Buffer) => {
        stderr += d.toString();
      });
      p.on("error", (e) => resolve({ code: 127, stdout, stderr: stderr + String(e.message) }));
      p.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
      p.stdin.on("error", () => {});
      p.stdin.end(o.input ?? "");
    });
  },
  async has(cmd) {
    const r = await nodeRunner.run(process.platform === "win32" ? "where" : "which", [cmd]);
    return r.code === 0;
  },
};

export function nodeFiles(root: string): Files {
  return {
    write(path, text, o = {}) {
      const abs = join(root, ...path.split("/"));
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text, o.mode === undefined ? undefined : { mode: o.mode });
      if (o.mode !== undefined) chmodSync(abs, o.mode);
    },
    read(path) {
      const abs = join(root, ...path.split("/"));
      return existsSync(abs) ? readFileSync(abs, "utf8") : null;
    },
  };
}

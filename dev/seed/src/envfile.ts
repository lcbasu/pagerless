import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** Sets KEY=VALUE pairs in an env-file text, keeping every other line (and comments) as they were. */
export function mergeEnv(text: string, values: Record<string, string>): string {
  const pending = new Map(Object.entries(values));
  for (const [k, v] of pending) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) throw new Error(`Bad env key ${k}`);
    if (/[\r\n]/.test(v)) throw new Error(`Env value for ${k} contains a newline`);
  }
  const lines = text.split("\n").map((line) => {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=/.exec(line);
    const key = m?.[1];
    if (key && pending.has(key)) {
      const v = pending.get(key) as string;
      pending.delete(key);
      return `${key}=${v}`;
    }
    return line;
  });
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const [k, v] of pending) lines.push(`${k}=${v}`);
  return `${lines.join("\n")}\n`;
}

export function readEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=(.*)$/.exec(line);
    if (m?.[1]) out[m[1]] = (m[2] ?? "").trim();
  }
  return out;
}

/** Updates (or creates, from `template` when given) an env file in place. */
export function upsertEnvFile(path: string, values: Record<string, string>, template?: string): void {
  const base = existsSync(path)
    ? readFileSync(path, "utf8")
    : template && existsSync(template)
      ? readFileSync(template, "utf8")
      : "";
  writeFileSync(path, mergeEnv(base, values), { mode: 0o600 });
}

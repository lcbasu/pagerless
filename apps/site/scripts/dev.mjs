#!/usr/bin/env node
// Local preview: builds the site, serves dist/ like Workers Static Assets would (/pricing → pricing.html),
// rebuilds on any change under src/ and reloads open pages. Port 5190.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const DIST = join(ROOT, ".dev-dist");
const PORT = Number(process.env.PORT ?? 5190);
let version = String(Date.now());

function rebuild() {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "src/build.ts"], {
    cwd: ROOT,
    env: { ...process.env, SITE_DEV: "1", SITE_OUT: ".dev-dist" },
    encoding: "utf8",
  });
  process.stdout.write(r.stdout);
  if (r.status !== 0) process.stderr.write(r.stderr);
  else version = String(Date.now());
}
rebuild();

let timer;
watch(join(ROOT, "src"), { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(rebuild, 150);
});

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function resolveFile(pathname) {
  const p = decodeURIComponent(pathname);
  const cands = p === "/" ? ["index.html"] : [p.slice(1), `${p.slice(1)}.html`, join(p.slice(1), "index.html")];
  for (const c of cands) {
    const f = join(DIST, c);
    if (f.startsWith(DIST) && existsSync(f) && statSync(f).isFile()) return f;
  }
  return null;
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/__v") return res.end(version);
  const f = resolveFile(url.pathname);
  if (!f) {
    res.writeHead(404, { "content-type": TYPES[".html"] });
    return res.end(existsSync(join(DIST, "404.html")) ? readFileSync(join(DIST, "404.html")) : "Not found");
  }
  res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" });
  res.end(readFileSync(f));
}).listen(PORT, () => console.log(`site: http://localhost:${PORT}`));

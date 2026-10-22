// Cron → check-in helper. Mirrors the schedule conversion in sdk/js/src/cli/jobs.ts (AWS cron() and
// rate(), "every N unit", 5-field cron, @macros) and computes the next runs in UTC.

export type Schedule = { cron: string } | { expectEverySeconds: number };

const UNIT_S: Record<string, number> = { minute: 60, minutes: 60, hour: 3600, hours: 3600, day: 86_400, days: 86_400 };
const MACROS: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
};

/** null when the expression can't be said exactly (AWS L, W, #) or isn't a schedule. */
export function toSchedule(input: string): Schedule | null {
  const s = input.trim();
  const rate = /^rate\((\d+)\s+(\w+)\)$/i.exec(s) ?? /^every (\d+) (\w+)$/i.exec(s);
  if (rate) {
    const n = Number(rate[1]) * (UNIT_S[(rate[2] ?? "").toLowerCase()] ?? 0);
    return n >= 60 ? { expectEverySeconds: n } : null;
  }
  const aws = /^cron\((.+)\)$/i.exec(s);
  if (aws) {
    const f = (aws[1] ?? "").trim().split(/\s+/);
    if (f.length !== 6 || f.some((x) => /[LW#]/.test(x))) return null;
    const dow = (f[4] ?? "*").replace(/\b([1-7])\b/g, (d) => String(Number(d) - 1));
    const cron = [f[0], f[1], f[2] === "?" ? "*" : f[2], f[3], dow === "?" ? "*" : dow].join(" ");
    return parseCron(cron) ? { cron } : null;
  }
  if (MACROS[s]) return { cron: s };
  return s.split(/\s+/).length === 5 && parseCron(s) ? { cron: s } : null;
}

const NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function field(spec: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of spec.toLowerCase().split(",")) {
    const m = /^(\*|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const num = (x: string) => (x in NAMES ? NAMES[x] : Number(x));
    let a = lo;
    let b = hi;
    if (m[1] !== "*") {
      const [x, y] = (m[1] ?? "").split("-");
      a = num(x ?? "") ?? Number.NaN;
      b = y === undefined ? (m[2] ? hi : a) : (num(y) ?? Number.NaN);
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (![a, b, step].every(Number.isInteger) || a < lo || b > hi + (hi === 6 ? 1 : 0) || a > b || step < 1)
      return null;
    for (let v = a; v <= b; v += step) out.add(hi === 6 && v === 7 ? 0 : v);
  }
  return out;
}

export type Cron = {
  min: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  mon: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
};

export function parseCron(expr: string): Cron | null {
  const e = MACROS[expr.trim()] ?? expr.trim();
  const f = e.split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, ho, dm, mo, dw] = f as [string, string, string, string, string];
  const min = field(mi, 0, 59);
  const hour = field(ho, 0, 23);
  const dom = field(dm, 1, 31);
  const mon = field(mo, 1, 12);
  const dow = field(dw, 0, 6);
  if (!min || !hour || !dom || !mon || !dow) return null;
  return { min, hour, dom, mon, dow, domAny: dm === "*", dowAny: dw === "*" };
}

/** The next `n` run times (UTC) after `from`. Standard cron rule: if both day fields are set, either matches. */
export function nextRuns(expr: string, from: Date, n: number): Date[] {
  const c = parseCron(expr);
  if (!c) return [];
  const out: Date[] = [];
  const t = new Date(Math.floor(from.getTime() / 60_000) * 60_000 + 60_000);
  for (let i = 0; i < 527_040 && out.length < n; i++) {
    const dayOk =
      c.domAny || c.dowAny
        ? c.dom.has(t.getUTCDate()) && c.dow.has(t.getUTCDay())
        : c.dom.has(t.getUTCDate()) || c.dow.has(t.getUTCDay());
    if (c.mon.has(t.getUTCMonth() + 1) && dayOk && c.hour.has(t.getUTCHours()) && c.min.has(t.getUTCMinutes()))
      out.push(new Date(t));
    t.setTime(t.getTime() + 60_000);
  }
  return out;
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[^a-z0-9]+|-+$/g, "")
      .slice(0, 64) || "job"
  );
}

export function snippets(slug: string, s: Schedule): { js: string; go: string; curl: string } {
  const js = "cron" in s ? `{ cron: "${s.cron}" }` : `{ expectEverySeconds: ${s.expectEverySeconds} }`;
  const go =
    "cron" in s
      ? `pagerless.Schedule{Cron: "${s.cron}"}`
      : `pagerless.Schedule{Every: ${s.expectEverySeconds} * time.Second}`;
  const body = JSON.stringify({
    schedule: "cron" in s ? { cron: s.cron } : { expectEverySeconds: s.expectEverySeconds },
  });
  return {
    js: `await monitor("${slug}", ${js}, () => run());`,
    go: `pagerless.Monitor(ctx, "${slug}", ${go}, run)`,
    curl: `curl -X POST https://events.pagerless.dev/v1/checkins/${slug} \\\n  -H "Authorization: Bearer $PAGERLESS_KEY" -H "Content-Type: application/json" \\\n  -d '${body}'`,
  };
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

function mount(): void {
  const expr = document.querySelector<HTMLInputElement>("#cron-expr");
  const name = document.querySelector<HTMLInputElement>("#cron-name");
  const out = document.querySelector<HTMLElement>("#cron-out");
  if (!expr || !name || !out) return;
  const render = () => {
    const s = toSchedule(expr.value);
    if (!s) {
      out.innerHTML =
        "<p>That isn't a schedule Pagerless can watch exactly. Use 5-field cron, an AWS cron() or rate() expression, or \"every 30 minutes\". AWS L, W and # can't be converted.</p>";
      return;
    }
    const slug = slugify(name.value || "my-job");
    const sn = snippets(slug, s);
    const runs =
      "cron" in s
        ? nextRuns(s.cron, new Date(), 5)
            .map((d) => `<li>${d.toISOString().replace("T", " ").slice(0, 16)} UTC</li>`)
            .join("")
        : "";
    out.innerHTML = `<p><strong>Schedule:</strong> <code>${escapeHtml("cron" in s ? s.cron : `every ${s.expectEverySeconds} seconds`)}</code></p>${
      runs ? `<p><strong>Next runs</strong></p><ol>${runs}</ol>` : ""
    }${[
      ["Node", sn.js],
      ["Go", sn.go],
      ["Any language", sn.curl],
    ]
      .map(
        ([l, c]) =>
          `<div class="code"><span class="code-l">${l}</span><pre><code>${escapeHtml(c ?? "")}</code></pre></div>`,
      )
      .join("")}`;
  };
  expr.addEventListener("input", render);
  name.addEventListener("input", render);
  render();
}

if (typeof document !== "undefined") mount();

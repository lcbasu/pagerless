// On-call schedule maker: a fair weekly (or N-day) rotation with a primary and a backup.

export type Shift = { start: string; end: string; primary: string; backup: string };

export function rotation(names: string[], startIso: string, days: number, shifts: number): Shift[] {
  const people = names.map((n) => n.trim()).filter(Boolean);
  if (people.length === 0 || days < 1 || shifts < 1) return [];
  const start = Date.parse(`${startIso}T00:00:00Z`);
  if (!Number.isFinite(start)) return [];
  const day = 86_400_000;
  return Array.from({ length: shifts }, (_, i) => {
    const s = new Date(start + i * days * day);
    const e = new Date(start + ((i + 1) * days - 1) * day);
    return {
      start: s.toISOString().slice(0, 10),
      end: e.toISOString().slice(0, 10),
      primary: people[i % people.length] ?? "",
      backup: people.length > 1 ? (people[(i + 1) % people.length] ?? "") : "(add a backup)",
    };
  });
}

export function toCsv(rows: Shift[]): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return ["Start,End,Primary,Backup", ...rows.map((r) => [r.start, r.end, q(r.primary), q(r.backup)].join(","))].join(
    "\n",
  );
}

/** Shifts per person, to check fairness. */
export function load(rows: Shift[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.primary] = (out[r.primary] ?? 0) + 1;
  return out;
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

function mount(): void {
  const names = document.querySelector<HTMLTextAreaElement>("#rot-names");
  const start = document.querySelector<HTMLInputElement>("#rot-start");
  const len = document.querySelector<HTMLSelectElement>("#rot-len");
  const count = document.querySelector<HTMLInputElement>("#rot-count");
  const out = document.querySelector<HTMLElement>("#rot-out");
  if (!names || !start || !len || !count || !out) return;
  if (!start.value) start.value = new Date().toISOString().slice(0, 10);
  const render = () => {
    const rows = rotation(
      names.value.split("\n"),
      start.value,
      Number(len.value),
      Math.min(Number(count.value) || 8, 104),
    );
    if (rows.length === 0) {
      out.innerHTML = "<p>Add at least one name.</p>";
      return;
    }
    const body = rows
      .map(
        (r) =>
          `<tr><th scope="row">${r.start} to ${r.end}</th><td>${esc(r.primary)}</td><td>${esc(r.backup)}</td></tr>`,
      )
      .join("");
    const csv = toCsv(rows);
    out.innerHTML = `<div class="tw"><table><caption>Your rotation</caption><thead><tr><th scope="col">Dates</th><th scope="col">Primary</th><th scope="col">Backup</th></tr></thead><tbody>${body}</tbody></table></div><button type="button" class="btn sm" id="rot-copy">Copy as CSV</button>`;
    document.querySelector("#rot-copy")?.addEventListener("click", async (e) => {
      const b = e.currentTarget as HTMLButtonElement;
      try {
        await navigator.clipboard.writeText(csv);
        b.textContent = "Copied";
      } catch {
        b.textContent = "Copy failed";
      }
    });
  };
  for (const el of [names, start, len, count]) el.addEventListener("input", render);
  render();
}

if (typeof document !== "undefined") mount();

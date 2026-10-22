// Uptime / SLA calculator. Pure functions are used by the build (the static table) and the page.

export const PERIODS: [string, number][] = [
  ["Day", 86_400],
  ["Week", 7 * 86_400],
  ["30 days", 30 * 86_400],
  ["Quarter (91 days)", 91 * 86_400],
  ["Year (365 days)", 365 * 86_400],
];

/** Allowed downtime in seconds for an availability percentage over a period. */
export function downtimeSeconds(percent: number, periodSeconds: number): number {
  const p = Math.min(Math.max(percent, 0), 100);
  return ((100 - p) / 100) * periodSeconds;
}

export function human(seconds: number): string {
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  const parts = [d && `${d} d`, h && `${h} h`, m && `${m} min`, s && `${s} s`].filter(Boolean);
  return parts.slice(0, 2).join(" ") || "0 s";
}

/** Availability needed to stay under `downtime` seconds in a period. */
export function percentFor(downtime: number, periodSeconds: number): number {
  return Math.max(0, 100 - (downtime / periodSeconds) * 100);
}

function mount(): void {
  const input = document.querySelector<HTMLInputElement>("#sla");
  const out = document.querySelector<HTMLElement>("#sla-out");
  if (!input || !out) return;
  const render = () => {
    const v = Number.parseFloat(input.value);
    if (!Number.isFinite(v) || v < 0 || v > 100) {
      out.textContent = "Enter a percentage between 0 and 100.";
      return;
    }
    const rows = PERIODS.map(
      ([label, secs]) => `<tr><th scope="row">${label}</th><td>${human(downtimeSeconds(v, secs))}</td></tr>`,
    ).join("");
    out.innerHTML = `<div class="tw"><table><caption>Allowed downtime at ${v}%</caption><thead><tr><th scope="col">Period</th><th scope="col">Downtime</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  };
  input.addEventListener("input", render);
  render();
}

if (typeof document !== "undefined") mount();

import { createHash } from "node:crypto";
import { esc } from "./html.ts";
import type { Page } from "./model.ts";
import { lcdText } from "./render.ts";

/**
 * One 1200×630 social card per page: the page's headline on paper, its pager on the right.
 * Drawn as SVG and rasterised with resvg at build time (fonts in ../fonts, OFL): deterministic,
 * no browser, ~10 ms a card.
 */

/** Greedy word wrap by an average glyph width; good enough for a headline. */
export function wrap(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1]?.replace(/[\s,.;:]*$/, "")}…`;
    return kept;
  }
  return lines;
}

export function ogSvg(page: Page, kicker: string): string {
  const lines = page.pager?.lines ?? ["PAGERLESS", "ALL QUIET"];
  const tone = page.pager?.tone ?? "green";
  const led = { red: "#ff4b2b", amber: "#f4b740", green: "#6fc35e", off: "#4a4f54" }[tone];
  const head = wrap(page.h1, 22, 4);
  const size = head.length > 3 ? 54 : 62;
  const lh = size * 1.12;
  const y0 = 200;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#f2eee3"/>
<rect x="0" y="560" width="1200" height="70" fill="#1e2022"/>
<text x="72" y="606" font-family="VT323" font-size="40" fill="#e9e5d6">pagerless</text>
<text x="1128" y="604" text-anchor="end" font-family="IBM Plex Sans" font-size="24" fill="#cfcbbe">pagerless.dev</text>
<text x="72" y="118" font-family="IBM Plex Sans" font-size="26" fill="#4f5355">${esc(kicker)}</text>
${head.map((l, i) => `<text x="72" y="${y0 + i * lh}" font-family="IBM Plex Sans" font-weight="700" font-size="${size}" fill="#1e2022" letter-spacing="-1.5">${esc(l)}</text>`).join("\n")}
<g transform="translate(770 150)">
<rect width="360" height="290" rx="30" fill="#1f2224"/>
<text x="180" y="44" text-anchor="middle" font-family="VT323" font-size="26" fill="#3a3e42">pagerless</text>
<rect x="18" y="64" width="324" height="130" rx="10" fill="#b0c58f"/>
<text x="36" y="118" font-family="VT323" font-size="36" fill="#1d2812">${esc(lcdText(lines[0]))}</text>
<text x="36" y="164" font-family="VT323" font-size="36" fill="#1d2812">${esc(lcdText(lines[1]))}_</text>
<rect x="98" y="226" width="44" height="18" rx="9" fill="#3b4045"/>
<rect x="158" y="226" width="44" height="18" rx="9" fill="${led}"/>
<rect x="218" y="226" width="44" height="18" rx="9" fill="#3b4045"/>
</g>
</svg>`;
}

/** File name for a page's card: content-addressed so a changed card gets a new URL (chat apps cache by URL). */
export function ogName(page: Page, svg: string): string {
  const slug = page.path === "/" ? "home" : page.path.slice(1).replace(/\//g, "-");
  return `/og/${slug}-${createHash("sha256").update(svg).digest("hex").slice(0, 8)}.png`;
}

import { esc, type Html, html, join, raw } from "./html.ts";
import type { Block, Tone } from "./model.ts";
import { abs } from "./site.ts";

/** Inline text → HTML: escapes, then [label](href), **bold**, `code`. External links get rel. */
export function inline(text: string): Html {
  let s = esc(text);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
    const ext = /^https?:\/\//.test(href) && !href.startsWith("https://pagerless.dev");
    return ext ? `<a href="${href}" rel="noopener">${label}</a>` : `<a href="${href}">${label}</a>`;
  });
  return raw(s);
}

/** Inline text → plain text (JSON-LD answers, meta). */
export function plain(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}

/** Inline text → Markdown with absolute links (the .md twin is read off-site). */
export function mdInline(text: string): string {
  return text.replace(/\]\((\/[^)]*)\)/g, (_m, p: string) => `](${abs(p)})`);
}

export function slug(text: string): string {
  return plain(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** LCD text: upper case, the characters VT323 on a pager can show (mirrors apps/web lcdText). */
export function lcdText(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/’/g, "'")
    .toUpperCase()
    .replace(/[^A-Z0-9 .,:>!?'\-_/[\]]/g, "");
}

export const LCD_MAX = 22;

/** The signature device: a pager with a two-line LCD and the status light. */
export function pager(
  lines: [string, string],
  tone: Tone = "green",
  brand?: string,
  size: "md" | "sm" | "lg" = "md",
): Html {
  const text = lines.map(lcdText);
  return html`<div class="pager tone-${tone}${size === "md" ? "" : ` ${size}`}" role="img" aria-label="${`Pager screen: ${text.join(". ")}`}">
<div class="brand" aria-hidden="true">${brand ? brand : raw('<span class="wordmark engraved">pagerless</span>')}</div>
<div class="lcd" aria-hidden="true">${text[0]}<br>${text[1]}<span class="cursor">_</span></div>
<div class="keys" aria-hidden="true"><span></span><span class="led"></span><span></span></div>
</div>`;
}

function headingTag(level: number, inner: Html, id?: string): Html {
  const l = Math.min(Math.max(level, 2), 6);
  return raw(`<h${l}${id ? ` id="${id}"` : ""}>${inner.value}</h${l}>`);
}

/** Blocks → HTML. Heading levels never skip: cards and FAQ items sit one level under the last heading. */
export function blocksHtml(blocks: Block[]): Html {
  let level = 1;
  const out: Html[] = [];
  for (const b of blocks) {
    switch (b.t) {
      case "h2": {
        level = 2;
        out.push(headingTag(2, inline(b.text), b.id ?? slug(b.text)));
        break;
      }
      case "h3":
        level = 3;
        out.push(headingTag(3, inline(b.text)));
        break;
      case "p":
        out.push(html`<p>${inline(b.text)}</p>`);
        break;
      case "ul":
        out.push(html`<ul>${b.items.map((i) => html`<li>${inline(i)}</li>`)}</ul>`);
        break;
      case "ol":
        out.push(html`<ol>${b.items.map((i) => html`<li>${inline(i)}</li>`)}</ol>`);
        break;
      case "code":
        out.push(codeBlock(b.code, b.label));
        break;
      case "table":
        out.push(
          html`<div class="tw" role="region" aria-label="${b.caption ?? "Table"}" tabindex="0"><table>${
            b.caption ? html`<caption>${b.caption}</caption>` : ""
          }<thead><tr>${b.head.map((h) => html`<th scope="col">${inline(h)}</th>`)}</tr></thead><tbody>${b.rows.map(
            (r) =>
              html`<tr>${r.map((c, i) => (i === 0 ? html`<th scope="row">${inline(c)}</th>` : html`<td>${inline(c)}</td>`))}</tr>`,
          )}</tbody></table></div>`,
        );
        break;
      case "steps":
        out.push(
          html`<ol class="steps">${b.items.map(
            (s) =>
              html`<li><p class="st-t">${inline(s.title)}</p><p>${inline(s.text)}</p>${s.code ? codeBlock(s.code) : ""}</li>`,
          )}</ol>`,
        );
        break;
      case "note":
        out.push(html`<p class="callout">${inline(b.text)}</p>`);
        break;
      case "pager":
        out.push(
          html`<figure class="pfig"><div class="stage">${pager(b.lines, b.tone, b.brand)}</div>${b.caption ? html`<figcaption>${inline(b.caption)}</figcaption>` : ""}</figure>`,
        );
        break;
      case "cards": {
        const l = level + 1;
        out.push(
          html`<ul class="cards">${b.items.map(
            (c) =>
              html`<li><a href="${c.href}">${headingTag(l, inline(c.title))}<span>${inline(c.text)}</span></a></li>`,
          )}</ul>`,
        );
        break;
      }
      case "faq": {
        level = 2;
        out.push(
          html`<section class="faq" aria-labelledby="faq"><h2 id="faq">Questions</h2>${b.items.map(
            (f) => html`<div class="qa"><h3>${inline(f.q)}</h3><p>${inline(f.a)}</p></div>`,
          )}</section>`,
        );
        break;
      }
      case "sources":
        out.push(
          html`<div class="sources"><p class="src-h">Sources</p><ol>${b.items.map(
            (s) => html`<li><a href="${s.url}" rel="noopener">${s.label}</a></li>`,
          )}</ol></div>`,
        );
        break;
      case "island":
        out.push(b.html);
        break;
    }
  }
  return join(out);
}

export function codeBlock(code: string, label?: string): Html {
  return html`<div class="code">${label ? html`<span class="code-l">${label}</span>` : ""}<pre><code>${code}</code></pre><button type="button" class="copy" data-copy hidden>Copy</button></div>`;
}

/** Blocks → Markdown, for /<path>.md and llms-full.txt. */
export function blocksMd(blocks: Block[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    switch (b.t) {
      case "h2":
        out.push(`## ${mdInline(b.text)}`);
        break;
      case "h3":
        out.push(`### ${mdInline(b.text)}`);
        break;
      case "p":
        out.push(mdInline(b.text));
        break;
      case "note":
        out.push(`> ${mdInline(b.text)}`);
        break;
      case "ul":
        out.push(b.items.map((i) => `- ${mdInline(i)}`).join("\n"));
        break;
      case "ol":
        out.push(b.items.map((i, n) => `${n + 1}. ${mdInline(i)}`).join("\n"));
        break;
      case "code":
        out.push(`\`\`\`${b.lang ?? ""}\n${b.code}\n\`\`\``);
        break;
      case "table": {
        const row = (r: string[]) => `| ${r.map((c) => mdInline(c).replace(/\|/g, "\\|")).join(" | ")} |`;
        out.push([row(b.head), `|${b.head.map(() => " --- ").join("|")}|`, ...b.rows.map(row)].join("\n"));
        break;
      }
      case "steps":
        out.push(
          b.items
            .map(
              (s, n) =>
                `${n + 1}. **${plain(s.title)}** ${mdInline(s.text)}${s.code ? `\n\n   \`\`\`\n   ${s.code.replace(/\n/g, "\n   ")}\n   \`\`\`` : ""}`,
            )
            .join("\n"),
        );
        break;
      case "pager":
        out.push(`\`\`\`\n${b.lines.map(lcdText).join("\n")}\n\`\`\`${b.caption ? `\n\n${mdInline(b.caption)}` : ""}`);
        break;
      case "cards":
        out.push(b.items.map((c) => `- [${plain(c.title)}](${abs(c.href)}): ${mdInline(c.text)}`).join("\n"));
        break;
      case "faq":
        out.push(["## Questions", ...b.items.map((f) => `### ${plain(f.q)}\n\n${mdInline(f.a)}`)].join("\n\n"));
        break;
      case "sources":
        out.push(["Sources:", ...b.items.map((s, n) => `${n + 1}. [${s.label}](${s.url})`)].join("\n"));
        break;
      case "island":
        out.push(b.md);
        break;
    }
  }
  return out.join("\n\n");
}

/** The one-line command as a small device: bezel, LCD line, copy key. */
export function cmd(text: string): Html {
  return html`<span class="cmd"><span class="cmd-s">${text}</span><button type="button" data-copy="${text}" hidden>Copy</button></span>`;
}

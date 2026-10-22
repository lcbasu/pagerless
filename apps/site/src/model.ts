import type { Html } from "./html.ts";

/**
 * The content model. Every page is data: a head (title, description), a hero and a list of blocks.
 * The same blocks render to HTML (the page), to Markdown (the page's .md twin and llms-full.txt) and
 * to JSON-LD (FAQPage, HowTo), so the three never disagree.
 *
 * Inline text may use [label](/path), **bold** and `code`; nothing else.
 */
export type Tone = "red" | "amber" | "green" | "off";

export type Block =
  | { t: "h2"; text: string; id?: string }
  | { t: "h3"; text: string }
  | { t: "p"; text: string }
  | { t: "ul"; items: string[] }
  | { t: "ol"; items: string[] }
  | { t: "code"; code: string; lang?: string; label?: string }
  | { t: "table"; head: string[]; rows: string[][]; caption?: string }
  | { t: "steps"; name: string; items: { title: string; text: string; code?: string }[] }
  | { t: "note"; text: string }
  | { t: "pager"; lines: [string, string]; tone?: Tone; caption?: string; brand?: string }
  | { t: "cards"; items: { href: string; title: string; text: string }[] }
  | { t: "faq"; items: { q: string; a: string }[] }
  | { t: "sources"; items: { label: string; url: string }[] }
  | { t: "island"; html: Html; md: string };

export type Family =
  | "core"
  | "docs"
  | "integrations"
  | "vs"
  | "alternatives"
  | "solutions"
  | "answers"
  | "glossary"
  | "guides"
  | "tools";

/** JSON-LD @type of the page's main entity. */
export type Kind =
  | "WebPage"
  | "TechArticle"
  | "Article"
  | "AboutPage"
  | "CollectionPage"
  | "DefinedTerm"
  | "WebApplication";

export type Page = {
  path: string;
  family: Family;
  /** <title>: 30–60 characters. */
  title: string;
  /** meta description: 70–160 characters. */
  description: string;
  h1: string;
  lede: string;
  eyebrow?: string;
  /** The pager headline: exactly two lines of at most 22 characters (the 2-line pager rule). */
  pager?: { lines: [string, string]; tone?: Tone };
  blocks: Block[];
  kind?: Kind;
  /** ISO date the content was last changed or checked. */
  updated: string;
  /** Extra JS module for an interactive tool, served from /js/<island>.js. */
  island?: string;
  /** Paths of related pages, shown under the content. */
  related?: string[];
  /** Hidden from search (404). */
  noindex?: boolean;
  /** Overrides for the home page's richer hero. */
  heroHtml?: Html;
  /** Short line used in llms.txt and hub cards (defaults to description). */
  summary?: string;
};

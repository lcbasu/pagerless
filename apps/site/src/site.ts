/** Site-wide constants. One place for every address a page links to. */
export const SITE = {
  name: "Pagerless",
  origin: "https://pagerless.dev",
  app: "https://app.pagerless.dev",
  signup: "https://app.pagerless.dev/signup",
  login: "https://app.pagerless.dev/login",
  mcp: "https://app.pagerless.dev/mcp",
  events: "https://events.pagerless.dev",
  connect: "npx pagerless connect",
  tagline: "On-call alerts for apps you built with AI: a phone call when it really breaks, a fix ready to approve.",
  /** The day this build's facts were last checked (competitor tables, prices). */
  checked: "2026-10-22",
  locale: "en",
  themeColor: "#f2eee3",
} as const;

export const abs = (path: string): string => (path === "/" ? `${SITE.origin}/` : `${SITE.origin}${path}`);

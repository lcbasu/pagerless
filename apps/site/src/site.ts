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

/**
 * What is published where, checked against the registries on SITE.checked. A page whose setup needs a
 * newer version than this shows a short "needs …" note; bump these when a release lands and the notes go.
 */
export const RELEASED = {
  /** npm "pagerless". The framework entry points (pagerless/next, /nuxt, …) arrive in 0.2.0. */
  npm: "0.2.0",
  /** PyPI "pagerless"; null while the package is not on PyPI. */
  pypi: "0.1.0" as string | null,
  /** github.com/lcbasu/pagerless-go and its adapter modules. */
  go: "0.2.0",
};

/** a < b for dotted numeric versions. */
export function older(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

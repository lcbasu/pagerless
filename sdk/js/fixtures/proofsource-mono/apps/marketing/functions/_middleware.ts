interface Env {
  API_ORIGIN: string;
}

/** Adds robots headers to check pages. */
export function robotsHeaderFor(url: URL): string | null {
  return url.pathname.startsWith("/check/") ? "noindex" : null;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const res = await context.next();
  const robots = robotsHeaderFor(new URL(context.request.url));
  if (robots) res.headers.set("x-robots-tag", robots);
  return res;
};

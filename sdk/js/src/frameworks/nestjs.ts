// Node only: starts Pagerless and installs the Node hooks on import, like "pagerless/auto".
import "../auto-node.js";
import { BaseExceptionFilter } from "@nestjs/core";
import { attempt, report, routeOf } from "./core.js";

/**
 * `pagerless/nestjs`: a global exception filter. In main.ts, after `NestFactory.create`:
 *
 *   usePagerless(app);
 *
 * or as a provider: `{ provide: APP_FILTER, useClass: PagerlessExceptionFilter }`.
 * Nest turns every error into a response before Node can see it; this filter reports 5xx and
 * unknown errors, then hands the exception to Nest's own BaseExceptionFilter, so responses and
 * logs are exactly what they were. Outside HTTP (GraphQL resolvers) it re-throws, as Nest does.
 */

interface HostLike {
  getType?: () => string;
  switchToHttp?: () => { getRequest?: () => unknown };
}

interface NestRequestLike {
  method?: string;
  url?: string;
  originalUrl?: string;
  route?: { path?: unknown };
  routeOptions?: { url?: unknown };
  routerPath?: unknown;
}

function routeFromRequest(req: NestRequestLike | undefined): string | undefined {
  if (!req) return undefined;
  const pattern = [req.route?.path, req.routeOptions?.url, req.routerPath].find((x) => typeof x === "string") as
    | string
    | undefined;
  return routeOf(req.method, pattern ?? req.originalUrl ?? req.url);
}

export class PagerlessExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    const h = host as HostLike;
    const type = attempt(() => h.getType?.()) ?? "http";
    const req =
      type === "http" ? (attempt(() => h.switchToHttp?.().getRequest?.()) as NestRequestLike | undefined) : undefined;
    report(exception, {
      framework: "nestjs",
      route: routeFromRequest(req),
      tags: type === "http" ? undefined : { context: type },
    });
    if (type !== "http") throw exception;
    super.catch(exception, host);
  }
}

type HttpAdapter = ConstructorParameters<typeof BaseExceptionFilter>[0];
/** Nest's ArgumentsHost (from @nestjs/common, which this package does not import). */
type ArgumentsHost = Parameters<BaseExceptionFilter["catch"]>[1];

interface NestAppLike {
  useGlobalFilters(...filters: never[]): unknown;
  getHttpAdapter?: () => unknown;
}

/** `app.useGlobalFilters(new PagerlessExceptionFilter(app.getHttpAdapter()))`, in one call. */
export function usePagerless<A extends NestAppLike>(app: A): A {
  try {
    const filter = new PagerlessExceptionFilter(app.getHttpAdapter?.() as HttpAdapter);
    (app.useGlobalFilters as (...filters: unknown[]) => unknown)(filter);
  } catch {
    // An unexpected app shape leaves it as it was.
  }
  return app;
}

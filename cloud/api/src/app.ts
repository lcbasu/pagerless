import { createPagerlessMcpHandler } from "@pagerless/mcp";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { emailAuth } from "./auth/email.js";
import { oauthAuth } from "./auth/oauth.js";
import { passkeyAuth } from "./auth/passkey.js";
import { ACCOUNT_HEADER, API_TOKEN_PREFIX, type AppEnv, loadPrincipal } from "./context.js";
import { b64url, sha256Hex } from "./crypto.js";
import { type Deps, depsFromEnv, type Env } from "./env.js";
import { ApiError, errorBody } from "./errors.js";
import { assertCliScope, cli } from "./routes/cli.js";
import { alerts, connections, home, hostHooks, secrets, settings, setup } from "./routes/dashboard.js";
import { actions, problems, questions } from "./routes/problems.js";
import { audit, me, plan, projects, report, signOut, tokens } from "./routes/projects.js";
import { services } from "./routes/services.js";
import { channels, people, rules, webhooks } from "./routes/settings.js";
import { twilio } from "./routes/twilio.js";

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type RateLimiter = { limit(o: { key: string }): Promise<{ success: boolean }> };

export type AppOptions = {
  /** Builds side-effecting dependencies from bindings. Tests replace it. */
  deps?: (env: Env) => Deps;
  /** Per-token limiter for /mcp. Default: the MCP_RATE_LIMIT binding. */
  mcpLimiter?: (env: Env) => RateLimiter | undefined;
};

export function createApp(opts: AppOptions = {}) {
  const makeDeps = opts.deps ?? depsFromEnv;
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    const inbound = c.req.header("x-request-id");
    const deps = makeDeps(c.env);
    c.set("deps", deps);
    c.set("requestId", inbound && REQUEST_ID_RE.test(inbound) ? inbound : `req_${b64url(deps.random(12))}`);
    c.set("principal", null);
    await next();
    c.header("x-request-id", c.var.requestId);
  });

  app.onError((err, c) => {
    const requestId = c.var.requestId ?? "unknown";
    if (err instanceof ApiError)
      return c.json(errorBody(err.code, err.message, requestId, err.details), err.status as 400);
    console.error(JSON.stringify({ level: "error", requestId, error: String(err?.stack ?? err) }));
    return c.json(errorBody("internal", "Something went wrong on our side. Please try again.", requestId), 500);
  });
  app.notFound((c) => c.json(errorBody("not_found", "Not found.", c.var.requestId ?? "unknown"), 404));

  app.get("/health", (c) => c.json({ ok: true }));

  // ingest runs as its own worker; in local dev it is reached through this one URL.
  app.all("/ingest/*", (c) => {
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(/^\/ingest/, "") || "/";
    return c.var.deps.ingest.fetch(new Request(url.toString(), c.req.raw));
  });

  // CORS for the web app only; credentials (the session cookie) allowed.
  app.use(
    "/v1/*",
    cors({
      origin: (origin, c) => (c.var.deps.config.webOrigins.includes(origin) ? origin : null),
      credentials: true,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["content-type", "authorization", ACCOUNT_HEADER, "x-request-id"],
      exposeHeaders: ["x-request-id"],
      maxAge: 600,
    }),
  );

  app.use("/v1/*", async (c, next) => {
    const principal = await loadPrincipal(c);
    c.set("principal", principal);
    assertCliScope(c);
    // CSRF: a cookie-authenticated write must come from our own origins (SameSite=Lax is the first wall).
    if (principal?.kind === "user" && principal.via === "cookie" && UNSAFE.has(c.req.method)) {
      const origin = c.req.header("origin");
      const { config } = c.var.deps;
      if (!origin || !(config.webOrigins.includes(origin) || origin === config.apiOrigin)) {
        throw new ApiError("forbidden", "This request came from another site.");
      }
    }
    await next();
  });

  app.route("/v1/auth/email", emailAuth);
  app.route("/v1/auth/oauth", oauthAuth);
  app.route("/v1/auth/passkey", passkeyAuth);
  app.post("/v1/auth/sign-out", signOut);
  app.post("/v1/auth/logout", signOut);
  app.route("/v1/cli", cli);
  app.route("/v1/me", me);
  app.route("/v1/problems", problems);
  app.route("/v1/actions", actions);
  app.route("/v1/questions", questions);
  app.route("/v1/rules", rules);
  app.route("/v1/people", people);
  app.route("/v1/channels", channels);
  app.route("/v1/webhooks", webhooks);
  app.route("/v1/projects", projects);
  app.route("/v1/projects", services);
  app.route("/v1/tokens", tokens);
  app.route("/v1/plan", plan);
  app.route("/v1/report", report);
  app.route("/v1/reports", report);
  app.route("/v1/audit", audit);
  app.route("/v1/home", home);
  app.route("/v1/alerts", alerts);
  app.route("/v1/settings", settings);
  app.route("/v1/setup", setup);
  app.route("/v1/secrets", secrets);
  app.route("/v1/connections", connections);
  app.route("/v1/hooks/hosts", hostHooks);
  app.route("/v1/hooks/twilio", twilio);

  // MCP for the customer's own agents. Per-account API tokens (`Bearer plt_…`), rate-limited per token.
  app.all("/mcp", async (c) => {
    const deps = c.var.deps;
    const raw =
      c.req
        .header("authorization")
        ?.replace(/^Bearer\s+/i, "")
        .trim() ?? "";
    const principal = raw.startsWith(API_TOKEN_PREFIX)
      ? await deps.directory.resolveApiToken(await sha256Hex(raw), deps.now())
      : null;
    if (principal && c.req.method !== "OPTIONS") {
      const limiter = (opts.mcpLimiter ?? ((e: Env) => e.MCP_RATE_LIMIT))(c.env);
      if (limiter && !(await limiter.limit({ key: principal.id })).success) {
        return c.json(
          {
            jsonrpc: "2.0",
            error: { code: -32029, message: "Too many requests for this token. Slow down." },
            id: null,
          },
          429,
          { "retry-after": "60" },
        );
      }
    }
    const handler = createPagerlessMcpHandler({
      account: (accountId) => deps.account(accountId),
      authenticate: async () => (principal ? { accountId: principal.accountId, tokenId: principal.id } : null),
      now: deps.now,
    });
    return handler(c.req.raw);
  });

  return app;
}

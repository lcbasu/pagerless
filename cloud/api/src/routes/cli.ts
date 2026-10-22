import {
  CLI_CODE_ALPHABET,
  CLI_POLL_PREFIX,
  CLI_TOKEN_PREFIX,
  CliAuthorizeBody,
  type CliAuthorizeStart,
  type CliCapabilities,
  type CliGrantView,
  CliReport,
  CliReportView,
  CliTiming,
  CliTokenBody,
  type CliTokenPoll,
  CliUserCode,
  formatUserCode,
  Ingest,
} from "@pagerless/schema";
import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { Hono } from "hono";
import { z } from "zod";
import { AssertionJson, PASSKEY_CHALLENGE_TTL_MS, verifyAssertion } from "../auth/passkey.js";
import { type AppEnv, type Ctx, readJson, requireAccount, requireUser } from "../context.js";
import { b64url, newId, newSecret, sha256Hex } from "../crypto.js";
import type { CliGrant } from "../directory.js";
import { ApiError, badRequest, forbidden, notFound } from "../errors.js";

/**
 * `npx pagerless connect`: device sign-in for the terminal (RFC 8628 in plain JSON).
 * The owner sees the code in the terminal and on the page, checks they match, and approves with their
 * passkey. The CLI then gets a one-hour token that can only reach the connect routes (CLI_SCOPE).
 */
export const cli = new Hono<AppEnv>();

/** Paths a CLI token may call. Anything else is a 403, whatever the route's own checks say. */
export const CLI_SCOPE: ReadonlyArray<RegExp> = [
  /^\/v1\/cli\/(capabilities|report)$/,
  /^\/v1\/projects(\/[^/]+(\/keys(\/[^/]+)?|\/status)?)?$/,
  /^\/v1\/connections$/,
  /^\/v1\/integrations\/aws(\/.*)?$/,
];

export function cliMayCall(path: string): boolean {
  return CLI_SCOPE.some((re) => re.test(path));
}

/** 8 letters, uniform over the alphabet (rejection sampling: no modulo bias). */
export function drawUserCode(random: (n: number) => Uint8Array): string {
  const n = CLI_CODE_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = "";
  while (out.length < 8) {
    for (const b of random(16)) {
      if (b < limit && out.length < 8) out += CLI_CODE_ALPHABET[b % n];
    }
  }
  return out;
}

/** Where apps send events when this server is not the package default (same rule as the web setup screen). */
export function eventsUrlFor(apiOrigin: string): string | null {
  const host = new URL(apiOrigin).host;
  const product = new URL(Ingest.baseUrl).host.replace(/^[^.]+\./, "");
  return host === product || host.endsWith(`.${product}`) ? null : `${apiOrigin}/ingest${Ingest.eventsPath}`;
}

/** Ingest's SNS intake: the product's events host, or this server's /ingest when self-hosted. */
export function snsEndpointFor(apiOrigin: string): string {
  return eventsUrlFor(apiOrigin) ? `${apiOrigin}/ingest/v1/aws/sns` : `${Ingest.baseUrl}/v1/aws/sns`;
}

function grantView(g: CliGrant): CliGrantView {
  return {
    userCode: formatUserCode(g.userCode),
    host: g.host,
    repo: g.repo,
    client: g.client,
    state: g.state,
    createdAt: g.createdAt,
    expiresAt: g.expiresAt,
  };
}

function codeParam(c: Ctx): string {
  const r = CliUserCode.safeParse(c.req.param("code") ?? "");
  if (!r.success) throw badRequest("That code doesn't look right. Check it against your terminal.");
  return r.data;
}

async function pendingGrant(c: Ctx, code: string): Promise<CliGrant> {
  const g = await c.var.deps.directory.getCliGrant(code, c.var.deps.now());
  if (!g) throw notFound("This code has expired. Run npx pagerless connect again.");
  if (g.state !== "pending") throw new ApiError("conflict", "This code was already used.");
  return g;
}

// ------------------------------------------------------------------ the terminal's side (no session)

cli.post("/authorize", async (c) => {
  const { directory, now, random, config } = c.var.deps;
  const body = await readJson(c, CliAuthorizeBody);
  const at = now();
  const pollToken = newSecret(CLI_POLL_PREFIX, random);
  const expiresAt = at + CliTiming.codeTtlS * 1000;
  for (let i = 0; i < 5; i++) {
    const userCode = drawUserCode(random);
    const created = await directory.createCliGrant({
      id: newId("cli", at, random),
      pollHash: await sha256Hex(pollToken),
      userCode,
      client: `${body.client.name}/${body.client.version}`,
      host: body.host,
      repo: body.repo,
      at,
      expiresAt,
    });
    if (!created) continue;
    const shown = formatUserCode(userCode);
    const start: CliAuthorizeStart = {
      userCode: shown,
      verifyUrl: `${config.webOrigin}/connect?code=${shown}`,
      pollToken,
      interval: CliTiming.pollIntervalS,
      expiresIn: CliTiming.codeTtlS,
    };
    return c.json(start, 201);
  }
  throw new ApiError("internal", "We couldn't make a code. Please try again.");
});

cli.post("/token", async (c) => {
  const { directory, now, random } = c.var.deps;
  const { pollToken } = await readJson(c, CliTokenBody);
  const at = now();
  const token = newSecret(CLI_TOKEN_PREFIX, random);
  const expiresAt = at + CliTiming.tokenTtlS * 1000;
  const r = await directory.pollCliGrant(await sha256Hex(pollToken), at, {
    // A little slack for clock jitter between polls.
    minIntervalMs: CliTiming.pollIntervalS * 1000 - 500,
    tokenHash: await sha256Hex(token),
    tokenExpiresAt: expiresAt,
  });
  let out: CliTokenPoll;
  if (r.status === "approved") {
    const account = await directory.getAccount(r.accountId);
    out = { status: "approved", token, expiresAt, account: { id: r.accountId, name: account?.name ?? "Your account" } };
  } else if (r.status === "slow_down") {
    out = { status: "slow_down", interval: CliTiming.pollIntervalS + 2 };
  } else {
    out = { status: r.status };
  }
  c.header("cache-control", "no-store");
  return c.json(out);
});

// ------------------------------------------------------------------ the owner's side (web, signed in)

cli.get("/authorize/:code", async (c) => {
  requireUser(c);
  const code = codeParam(c);
  const g = await c.var.deps.directory.getCliGrant(code, c.var.deps.now());
  if (!g) throw notFound("This code has expired. Run npx pagerless connect again.");
  return c.json(grantView(g));
});

/** Passkey options bound to this code and this person. */
cli.post("/authorize/:code/options", async (c) => {
  const { user } = requireUser(c);
  const code = codeParam(c);
  await pendingGrant(c, code);
  const { directory, random, now, config } = c.var.deps;
  const passkeys = await directory.listPasskeys(user.id);
  if (passkeys.length === 0) {
    throw new ApiError(
      "forbidden",
      "Add a passkey first. Connecting code needs Face ID or your fingerprint.",
      undefined,
      {
        code: "passkey_required",
        status: 403,
      },
    );
  }
  const options = await generateAuthenticationOptions({
    rpID: config.rpId,
    challenge: random(32),
    userVerification: "required",
    allowCredentials: passkeys.map((p) => ({ id: p.id, transports: p.transports })),
    timeout: PASSKEY_CHALLENGE_TTL_MS,
  });
  await directory.putChallenge({
    id: `cli:${code}:${user.id}`,
    purpose: "cli",
    userId: user.id,
    challenge: options.challenge,
    expiresAt: now() + PASSKEY_CHALLENGE_TTL_MS,
  });
  return c.json(options);
});

cli.post("/authorize/:code/approve", async (c) => {
  const { user } = requireUser(c);
  const a = await requireAccount(c, { ownerOnly: true });
  const code = codeParam(c);
  const body = await readJson(c, z.object({ response: AssertionJson }));
  const { directory, now } = c.var.deps;
  await pendingGrant(c, code);
  const saved = await directory.takeChallenge(`cli:${code}:${user.id}`, now());
  if (!saved) throw new ApiError("gone", "The passkey check timed out. Try Allow again.");
  await verifyAssertion(c, { response: body.response, expectedChallenge: saved.challenge, userId: user.id });
  if (!(await directory.decideCliGrant(code, { approve: true, accountId: a.accountId, userId: user.id }, now()))) {
    throw new ApiError("conflict", "This code was already used.");
  }
  return c.json({ ok: true, state: "approved" });
});

cli.post("/authorize/:code/deny", async (c) => {
  const { user } = requireUser(c);
  const code = codeParam(c);
  await c.var.deps.directory.decideCliGrant(code, { approve: false, userId: user.id }, c.var.deps.now());
  return c.json({ ok: true, state: "denied" });
});

// ------------------------------------------------------------------ what the CLI may set up, and its report

cli.get("/capabilities", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const { config, directory, random, now } = c.var.deps;
  const aws = config.cli.awsRole;
  const caps: CliCapabilities = {
    eventsUrl: eventsUrlFor(config.apiOrigin),
    snsEndpoint: snsEndpointFor(config.apiOrigin),
    awsRole: aws
      ? {
          ...aws,
          externalId: await directory.externalId(a.accountId, `pl-${b64url(random(24))}`, now()),
        }
      : null,
  };
  return c.json(caps);
});

cli.post("/report", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const p = c.var.principal;
  const { directory, now } = c.var.deps;
  const report = await readJson(c, CliReport);
  if (!(await directory.getProject(a.accountId, report.projectId))) throw notFound("We couldn't find this app.");
  await directory.putCliReport({
    accountId: a.accountId,
    projectId: report.projectId,
    repo: p?.kind === "cli" ? p.repo : null,
    report: JSON.stringify(report),
    at: now(),
  });
  return c.json({ ok: true }, 201);
});

/** The setup screen: what the terminal last connected for this account. */
cli.get("/report", async (c) => {
  const a = await requireAccount(c);
  const latest = await c.var.deps.directory.latestCliReport(a.accountId);
  if (!latest) return c.json({ report: null });
  const parsed = CliReport.safeParse(JSON.parse(latest.report));
  if (!parsed.success) return c.json({ report: null });
  return c.json({ report: CliReportView.parse({ ...parsed.data, at: latest.at, repo: latest.repo }) });
});

/** Only the CLI's own scope; a person's session is never narrowed here. */
export function assertCliScope(c: Ctx): void {
  if (c.var.principal?.kind === "cli" && !cliMayCall(new URL(c.req.url).pathname)) {
    throw forbidden("A terminal sign-in can only connect apps. Use the Pagerless app for this.");
  }
}

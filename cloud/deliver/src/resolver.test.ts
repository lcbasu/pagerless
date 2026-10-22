import { AccountError } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { Deliverer } from "./deliver.js";
import { secretResolverFor } from "./resolver.js";
import {
  AccountSecretResolver,
  type AccountSecretsStub,
  ChainSecretResolver,
  EnvSecretResolver,
  SecretError,
  SecretUnavailableError,
} from "./secrets.js";
import { channel, fakeFetch, maya, NOW, recordingLogger, request } from "./testkit.js";

const ACCOUNT_TOKEN = "123456:ACCOUNT-SECRET-telegram";
const REF = { name: "telegram_bot", scope: "con_t" };

/** Behaves like AccountDO: the value, or AccountError "[not_found]" for an unknown reference. */
function stub(values: Record<string, string>, calls: string[] = []): AccountSecretsStub {
  return {
    async resolveSecret(ref) {
      calls.push(ref);
      const v = values[ref];
      if (v === undefined) throw new AccountError("not_found", `no secret ${ref}`);
      return v;
    },
  };
}

const down: AccountSecretsStub = {
  resolveSecret: async () => Promise.reject(new Error(`rpc failed: ${ACCOUNT_TOKEN}`)),
};

/** Fake DurableObjectNamespace recording which account was addressed. */
function namespace(s: AccountSecretsStub) {
  const names: string[] = [];
  return {
    names,
    ns: {
      idFromName: (n: string) => {
        names.push(n);
        return { n };
      },
      get: () => s,
    },
  };
}

describe("AccountSecretResolver", () => {
  it("asks AccountDO with the full reference", async () => {
    const calls: string[] = [];
    const r = new AccountSecretResolver(stub({ "secret:telegram_bot:con_t": ACCOUNT_TOKEN }, calls));
    expect(await r.resolve(REF)).toBe(ACCOUNT_TOKEN);
    expect(calls).toEqual(["secret:telegram_bot:con_t"]);
  });

  it("reports an unknown reference as not set", async () => {
    await expect(new AccountSecretResolver(stub({})).resolve(REF)).rejects.toThrow(
      "Secret telegram_bot for con_t is not set.",
    );
  });

  it("reports an RPC failure as unavailable, without the failure text", async () => {
    const err = await new AccountSecretResolver(down).resolve(REF).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SecretUnavailableError);
    expect(String((err as Error).message)).not.toContain(ACCOUNT_TOKEN);
  });
});

describe("ChainSecretResolver", () => {
  const env = new EnvSecretResolver({ SECRET_TELEGRAM_BOT_CON_T: "from-env" });

  it("uses the account first", async () => {
    const r = new ChainSecretResolver([new AccountSecretResolver(stub({ "secret:telegram_bot:con_t": "acct" })), env]);
    expect(await r.resolve(REF)).toBe("acct");
  });

  it("falls back to env (platform and dev secrets)", async () => {
    const r = new ChainSecretResolver([new AccountSecretResolver(stub({})), env]);
    expect(await r.resolve(REF)).toBe("from-env");
  });

  it("prefers 'unavailable' over 'not set' when nothing resolves", async () => {
    const r = new ChainSecretResolver([new AccountSecretResolver(down), new EnvSecretResolver({})]);
    await expect(r.resolve(REF)).rejects.toBeInstanceOf(SecretUnavailableError);
    const r2 = new ChainSecretResolver([new AccountSecretResolver(stub({})), new EnvSecretResolver({})]);
    const e2 = await r2.resolve(REF).catch((e: unknown) => e);
    expect(e2).toBeInstanceOf(SecretError);
    expect(e2).not.toBeInstanceOf(SecretUnavailableError);
  });
});

describe("secretResolverFor", () => {
  it("addresses the account's AccountDO by name, then env", async () => {
    const { ns, names } = namespace(stub({}));
    const r = secretResolverFor({ ACCOUNT: ns, SECRET_TELEGRAM_BOT_CON_T: "env" } as never, "acc_1");
    expect(await r.resolve(REF)).toBe("env");
    expect(names).toEqual(["acc_1"]);
  });

  it("uses env only without an account id", async () => {
    const { ns, names } = namespace(stub({}));
    const r = secretResolverFor({ ACCOUNT: ns } as never, null);
    await expect(r.resolve(REF)).rejects.toThrow(/not set/);
    expect(names).toEqual([]);
  });
});

describe("Deliverer with account secrets", () => {
  const tg = channel("telegram", { botToken: "secret:telegram_bot:con_t", chatId: "1" });

  function make(s: AccountSecretsStub, replies: Parameters<typeof fakeFetch>[0]) {
    const { ns, names } = namespace(s);
    const f = fakeFetch(replies);
    const logger = recordingLogger();
    const d = new Deliverer({
      env: { ACCOUNT: ns },
      secrets: (accountId) => secretResolverFor({ ACCOUNT: ns }, accountId),
      fetch: f.fn,
      now: () => NOW,
      log: logger.log,
    });
    return { d, f, names, lines: logger.lines };
  }

  it("resolves through the request's account and never leaks the value", async () => {
    const { d, f, names, lines } = make(stub({ "secret:telegram_bot:con_t": ACCOUNT_TOKEN }), [
      new TypeError(`connect failed https://api.telegram.org/bot${ACCOUNT_TOKEN}/sendMessage`),
    ]);
    const r = await d.send(request(tg));
    expect(names).toEqual(["acc_1"]);
    expect(f.calls[0]?.url).toContain(ACCOUNT_TOKEN);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r) + lines.join()).not.toContain(ACCOUNT_TOKEN);
  });

  it("passes the accountId given to test()", async () => {
    const { d, names } = make(stub({ "secret:telegram_bot:con_t": ACCOUNT_TOKEN }), [
      { status: 200, body: { ok: true, result: { message_id: 1 } } },
    ]);
    expect((await d.test(tg, maya, "acc_9")).ok).toBe(true);
    expect(names).toEqual(["acc_9"]);
  });

  it("reports an AccountDO outage as retryable, in plain words", async () => {
    const { d, f, lines } = make(down, []);
    const r = await d.send(request(tg));
    expect(r.error).toBe("Pagerless could not read this account's saved secrets right now.");
    expect(f.calls).toHaveLength(0);
    expect(lines.join()).toContain('"retryable":true');
    expect(lines.join()).not.toContain(ACCOUNT_TOKEN);
  });
});

import { describe, expect, it } from "vitest";
import { ApiError, createApi } from "./api";
import { createMockServer } from "./mock/server";

const reply = (status: number, body: unknown) => async () =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

describe("api client", () => {
  it("validates responses against @pagerless/schema", async () => {
    const api = createApi(createMockServer());
    const view = await api.problem("prb_payments");
    expect(view.problem.decision.floor).toBe("payments_failing");
    expect(view.actions[0]?.state).toBe("awaiting_approval");
  });

  it("rejects a response that breaks the contract", async () => {
    const api = createApi({ fetch: reply(200, { problems: [{ id: "x" }] }) });
    await expect(api.problems()).rejects.toMatchObject({ name: "ApiError", code: "bad_response" });
  });

  it("surfaces the server's plain-words error", async () => {
    const api = createApi({ fetch: reply(409, { error: { code: "not_waiting", message: "Already done." } }) });
    const err = await api.requestApproval("act_1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "not_waiting", message: "Already done." });
  });

  it("never shows raw server text for unknown errors", async () => {
    const api = createApi({ fetch: reply(500, "<html>stack trace</html>") });
    await expect(api.me()).rejects.toMatchObject({ status: 500, code: "bad_response" });
    const api2 = createApi({ fetch: reply(502, { nope: true }) });
    await expect(api2.me()).rejects.toMatchObject({
      code: "http_502",
      message: "Something went wrong on our side. Try again.",
    });
  });

  it("maps a network failure to a plain message", async () => {
    const api = createApi({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(api.home()).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("validates outgoing rules before sending", async () => {
    let sent = false;
    const api = createApi({
      fetch: async () => {
        sent = true;
        return new Response("{}");
      },
    });
    // @ts-expect-error: invalid mode on purpose
    await expect(api.setRule({ kind: "restart", mode: "sometimes" })).rejects.toThrow();
    expect(sent).toBe(false);
  });

  it("encodes path params", async () => {
    const urls: string[] = [];
    const api = createApi({
      fetch: async (u) => {
        urls.push(String(u));
        return new Response(JSON.stringify({ error: { code: "not_found", message: "x" } }), { status: 404 });
      },
    });
    await api.problem("../admin").catch(() => {});
    expect(urls).toEqual(["/v1/problems/..%2Fadmin"]);
  });
});

describe("mock server", () => {
  it("runs the approval flow: challenge, approve, problem resolved", async () => {
    const server = createMockServer();
    const api = createApi(server);
    const c = await api.requestApproval("act_undo");
    expect(c.actionId).toBe("act_undo");
    const action = await api.approve("act_undo", {
      method: "passkey",
      credentialId: "c",
      clientDataJSON: "d",
      authenticatorData: "a",
      signature: "s",
    });
    expect(action.state).toBe("done");
    expect(action.approval?.method).toBe("passkey");
    const view = await api.problem("prb_payments");
    expect(view.problem.state).toBe("resolved");
  });

  it("approve without a challenge is refused", async () => {
    const api = createApi(createMockServer());
    await expect(api.approve("act_undo", { method: "tap", sessionId: "s" })).rejects.toMatchObject({ status: 410 });
  });

  it("refuses to turn on data changes", async () => {
    const api = createApi(createMockServer());
    await expect(api.setRule({ kind: "data_change", mode: "alone" })).rejects.toMatchObject({ status: 403 });
  });

  it("reports the app online after the configured number of polls", async () => {
    const api = createApi(createMockServer({ onlineAfterPolls: 1 }));
    expect((await api.projectStatus("prj_shop")).online).toBe(false);
    expect(await api.projectStatus("prj_shop")).toMatchObject({ online: true, service: "mayas-shop" });
  });
});

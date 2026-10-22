import { HttpError, jsonBody, Router } from "@pagerless/dev-kit";
import { type Bridge, InvalidPayload, PushRequest } from "./bridge.js";

export function buildApp(bridge: Bridge): Router {
  const r = new Router();
  r.get("/health", () => ({ status: 200, body: { ok: true } }));

  r.post("/push", async (req) => {
    const parsed = PushRequest.safeParse(jsonBody(req));
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
      throw new HttpError(400, { error: { code: "bad_request", message } });
    }
    try {
      const rec = await bridge.push(parsed.data);
      // 502 when the Simulator refused it, so the caller's delivery path records a failure (louder, not quieter).
      return { status: rec.status === "failed" ? 502 : 202, body: rec };
    } catch (e) {
      if (e instanceof InvalidPayload) throw new HttpError(400, { error: { code: "bad_request", message: e.message } });
      throw e;
    }
  });

  r.get("/pushes", () => ({ status: 200, body: { pushes: [...bridge.pushes].reverse() } }));
  r.delete("/pushes", () => {
    bridge.clear();
    return { status: 200, body: { ok: true } };
  });
  return r;
}

import type { AdapterContext, HttpRequest, SendOk } from "../adapter.js";
import { DeliveryError, execute, readText, requireEnv } from "../adapter.js";

/** Contract with dev/push-bridge (:3400): POST /push {platform, deviceToken, payload}. */
export function buildBridgeRequest(
  bridgeUrl: string,
  platform: "ios" | "android",
  deviceToken: string,
  payload: unknown,
): HttpRequest {
  return {
    method: "POST",
    url: `${bridgeUrl.replace(/\/+$/, "")}/push`,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ platform, deviceToken, payload }),
  };
}

export async function sendViaBridge(
  ctx: AdapterContext,
  platform: "ios" | "android",
  deviceToken: string,
  payload: unknown,
): Promise<SendOk> {
  const url = requireEnv(ctx.env.DEV_PUSH_BRIDGE_URL, "DEV_PUSH_BRIDGE_URL");
  const res = await execute(ctx, buildBridgeRequest(url, platform, deviceToken, payload));
  if (!res.ok) {
    const text = await readText(res, 300);
    throw new DeliveryError(`The dev push bridge refused the alert (${res.status}): ${text}`, res.status >= 500);
  }
  return { providerId: `dev-bridge:${deviceToken.slice(0, 8)}` };
}

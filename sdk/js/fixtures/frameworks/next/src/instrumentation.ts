import { registerOTel } from "@vercel/otel";

export async function register() {
  registerOTel({ serviceName: "storefront" });
}

export async function onRequestError(err: unknown, request: { path: string }, context: { routePath: string }) {
  console.error("request failed", request.path, context.routePath, err);
}

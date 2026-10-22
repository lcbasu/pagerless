import { STATUS_CODE } from "@std/http";

Deno.serve({ port: 8000 }, (req) => {
  if (new URL(req.url).pathname === "/health") return new Response("ok");
  return new Response("not found", { status: STATUS_CODE.NotFound });
});

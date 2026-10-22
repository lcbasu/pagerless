import { randomBytes } from "node:crypto";
import { IngestBatch, type IngestEvent } from "@pagerless/schema";
import { z } from "zod";
import { urls } from "../config.js";
import { Http } from "../http.js";

/** Sends events the way an app does (JSON event API, Bearer ingest key), validated with the wire schema. */
export async function sendEvents(ingestKey: string, events: Array<Partial<IngestEvent>>): Promise<void> {
  const batch = IngestBatch.parse({
    events: events.map((e) => ({
      v: 1,
      id: randomBytes(12).toString("hex"),
      type: "error",
      ts: Date.now(),
      service: "mayas-shop",
      ...e,
    })),
  });
  const http = new Http({
    base: urls.api,
    owner: "cloud/ingest",
    headers: () => ({ authorization: `Bearer ${ingestKey}` }),
  });
  await http.post("/ingest/v1/events", z.looseObject({ accepted: z.number() }), batch);
}

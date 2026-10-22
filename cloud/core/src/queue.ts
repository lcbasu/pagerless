import { type IngestResult, QueueMessage } from "@pagerless/schema";
import type { Env } from "./env.js";

/** The slice of AccountDO the consumer calls; a seam for tests. */
export type IngestTarget = { ingest(messages: QueueMessage[]): Promise<IngestResult> };

export type ConsumeSummary = { accounts: number; acked: number; retried: number; poison: number };

/**
 * Queue consumer for pl-ingest-events. Messages are grouped by account and each AccountDO is called
 * once per batch (accounts in parallel). A failed account call retries only that account's
 * messages; the DO's durable dedupe makes the retry safe. A body that fails the schema can never
 * succeed, so it is acked (and logged) instead of poisoning the batch.
 */
export async function consume(
  batch: MessageBatch<unknown>,
  target: (accountId: string) => IngestTarget,
): Promise<ConsumeSummary> {
  const groups = new Map<string, Array<{ msg: Message<unknown>; body: QueueMessage }>>();
  let poison = 0;
  for (const msg of batch.messages) {
    const parsed = QueueMessage.safeParse(msg.body);
    if (!parsed.success) {
      poison++;
      console.error(JSON.stringify({ msg: "ingest message failed schema; dropped", id: msg.id }));
      msg.ack();
      continue;
    }
    const list = groups.get(parsed.data.accountId) ?? [];
    list.push({ msg, body: parsed.data });
    groups.set(parsed.data.accountId, list);
  }

  let acked = 0;
  let retried = 0;
  await Promise.all(
    [...groups].map(async ([accountId, items]) => {
      try {
        await target(accountId).ingest(items.map((i) => i.body));
        for (const i of items) i.msg.ack();
        acked += items.length;
      } catch (err) {
        console.error(
          JSON.stringify({
            msg: "account ingest failed; retrying",
            accountId,
            count: items.length,
            error: err instanceof Error ? err.message.slice(0, 300) : "unknown",
          }),
        );
        for (const i of items) i.msg.retry({ delaySeconds: Math.min(60, 2 ** Math.min(i.msg.attempts, 6)) });
        retried += items.length;
      }
    }),
  );
  return { accounts: groups.size, acked, retried, poison };
}

export function accountTarget(env: Env): (accountId: string) => IngestTarget {
  return (accountId) => env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId));
}

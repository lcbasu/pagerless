import { hashIngestKey, type IngestEvent, type IngestKeyRecord, type QueueMessage } from "@pagerless/schema";

/** Test helpers. Not imported by the worker entry. */

export class FakeQueue {
  readonly batches: QueueMessage[][] = [];
  /** Return true to make the n-th sendBatch call (0-based) reject. */
  failOn: (call: number) => boolean = () => false;
  #calls = 0;

  get messages(): QueueMessage[] {
    return this.batches.flat();
  }

  async send(body: QueueMessage): Promise<void> {
    await this.sendBatch([{ body }]);
  }

  async sendBatch(msgs: Iterable<{ body: QueueMessage }>): Promise<void> {
    const call = this.#calls++;
    if (this.failOn(call)) throw new Error(`queue down (call ${call})`);
    this.batches.push([...msgs].map((m) => m.body));
  }

  asQueue(): Queue<QueueMessage> {
    // Structural fake of the producer API used by ingest (send, sendBatch).
    return this as unknown as Queue<QueueMessage>;
  }
}

export async function putKey(kv: KVNamespace, rawKey: string, record: IngestKeyRecord): Promise<void> {
  await kv.put(await hashIngestKey(rawKey), JSON.stringify(record));
}

let seq = 0;
export function event(over: Partial<IngestEvent> = {}): IngestEvent {
  seq++;
  return {
    v: 1,
    id: `evt_test_${String(seq).padStart(6, "0")}`,
    type: "error",
    ts: 1_760_000_000_000,
    service: "shop",
    env: "production",
    count: 1,
    error: { type: "TypeError", message: "card is undefined" },
    ...over,
  };
}

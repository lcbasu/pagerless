import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createIngest } from "./app.js";
import type { Env } from "./env.js";
import { tokenBucketLimiter } from "./ratelimit.js";
import { cloudWatchAlarm, FakeQueue, putKey, SnsSigner, TOPIC_ARN } from "./testing.js";

const BASE = "https://ingest.test";
const KEY = "plk_test_aws_key_0001";
const RECORD = { accountId: "acc_proof", projectId: "prj_proof", revoked: false };
const SUBSCRIBE_URL =
  "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=arn:aws:sns:us-east-1:123456789012:proofsource-alarms&Token=tok";

let clock: number;
let queue: FakeQueue;
let testEnv: Env;
let signer: SnsSigner;
let app: ReturnType<typeof createIngest>;

beforeEach(async () => {
  clock = 1_760_000_000_000;
  queue = new FakeQueue();
  testEnv = { KEYS: env.KEYS, INGEST_QUEUE: queue.asQueue() };
  signer = await SnsSigner.create();
  app = createIngest({
    now: () => clock,
    randomId: () => "uuid",
    limiter: () => tokenBucketLimiter({ now: () => clock, capacity: 10_000 }),
    fetch: signer.fetch,
  });
  await putKey(env.KEYS, KEY, RECORD);
});

const basic = (user: string, pass: string) => `Basic ${btoa(`${user}:${pass}`)}`;

function sns(body: unknown, opts: { query?: string; auth?: string | null } = {}): Request {
  const headers: Record<string, string> = {
    "content-type": "text/plain; charset=UTF-8",
    "x-amz-sns-message-type": String((body as { Type?: unknown }).Type ?? ""),
  };
  const auth = opts.auth === undefined ? basic("pagerless", KEY) : opts.auth;
  if (auth !== null) headers.authorization = auth;
  return new Request(`${BASE}/v1/aws/sns${opts.query ?? ""}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function call(req: Request) {
  const res = await app.fetch(req, testEnv);
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, res };
}

function subscription(over: Record<string, unknown> = {}) {
  return {
    Type: "SubscriptionConfirmation",
    MessageId: "165545c9-2a5c-472c-8df2-7ff2be2b3b1b",
    Token: "tok",
    TopicArn: TOPIC_ARN,
    Message: "You have chosen to subscribe to the topic. To confirm, visit the SubscribeURL.",
    SubscribeURL: SUBSCRIBE_URL,
    Timestamp: "2026-10-22T08:00:00.000Z",
    ...over,
  };
}

describe("auth", () => {
  it("takes the key from basic auth (password or bare user) or ?key=", async () => {
    const body = await signer.sign(signer.notification(cloudWatchAlarm()));
    expect((await call(sns(body))).status).toBe(200);
    expect((await call(sns(body, { auth: `Basic ${btoa(KEY)}` }))).status).toBe(200);
    expect((await call(sns(body, { auth: null, query: `?key=${KEY}` }))).status).toBe(200);
  });

  it("challenges with Basic when the key is missing or wrong, so SNS retries with credentials", async () => {
    const body = await signer.sign(signer.notification(cloudWatchAlarm()));
    const none = await call(sns(body, { auth: null }));
    expect(none.status).toBe(401);
    expect(none.res.headers.get("www-authenticate")).toBe('Basic realm="pagerless"');
    expect((await call(sns(body, { auth: basic("pagerless", "plk_wrong") }))).status).toBe(401);
    expect(queue.messages).toHaveLength(0);
  });
});

describe("subscription handshake", () => {
  it("confirms a signed SubscriptionConfirmation by visiting the AWS SubscribeURL", async () => {
    signer.routes.set(SUBSCRIBE_URL, () => new Response("<ConfirmSubscriptionResponse/>"));
    const r = await call(sns(await signer.sign(subscription(), "1")));
    expect(r).toMatchObject({ status: 200, body: { confirmed: true } });
    expect(signer.fetched).toContain(SUBSCRIBE_URL);
  });

  it("refuses a SubscribeURL that is not on an SNS host, and never fetches it", async () => {
    const evil = "https://attacker.example/?Action=ConfirmSubscription";
    const r = await call(sns(await signer.sign(subscription({ SubscribeURL: evil }))));
    expect(r.status).toBe(400);
    expect(signer.fetched).not.toContain(evil);
  });

  it("does not follow an unsigned confirmation", async () => {
    const forged = { ...(await signer.sign(subscription())), Token: "other" };
    const r = await call(sns(forged));
    expect(r.status).toBe(403);
    expect(signer.fetched).not.toContain(SUBSCRIBE_URL);
  });

  it("returns 502 when AWS does not accept the confirmation, so SNS retries", async () => {
    signer.routes.set(SUBSCRIBE_URL, () => new Response("no", { status: 403 }));
    expect((await call(sns(await signer.sign(subscription())))).status).toBe(502);
  });

  it("acknowledges an UnsubscribeConfirmation", async () => {
    const r = await call(sns(await signer.sign(subscription({ Type: "UnsubscribeConfirmation" }))));
    expect(r).toMatchObject({ status: 200, body: { ok: true } });
    expect(queue.messages).toHaveLength(0);
  });
});

describe("alarm notifications", () => {
  it("queues ALARM as a custom event with the topic's level, and OK as a resolve for the same alarm", async () => {
    const alarm = await signer.sign(signer.notification(cloudWatchAlarm()));
    const ok = await signer.sign(signer.notification(cloudWatchAlarm({ NewStateValue: "OK", OldStateValue: "ALARM" })));
    expect(await call(sns(alarm, { query: "?level=page" }))).toMatchObject({ status: 200, body: { accepted: 1 } });
    expect(await call(sns(ok, { query: "?level=page" }))).toMatchObject({ status: 200, body: { accepted: 1 } });
    const [a, b] = queue.messages;
    expect(a).toMatchObject({
      accountId: "acc_proof",
      projectId: "prj_proof",
      event: { type: "custom", severity: "wake", title: "AWS alarm: api-5xx" },
    });
    expect(b).toMatchObject({ event: { type: "resolve", fingerprint: a?.event.fingerprint } });
  });

  it("counts an SNS redelivery once", async () => {
    const alarm = await signer.sign(signer.notification(cloudWatchAlarm()));
    await call(sns(alarm));
    expect(await call(sns(alarm))).toMatchObject({ status: 200, body: { accepted: 0, duplicates: 1 } });
    expect(queue.messages).toHaveLength(1);
  });

  it("answers 200 for INSUFFICIENT_DATA without queueing anything", async () => {
    const m = await signer.sign(signer.notification(cloudWatchAlarm({ NewStateValue: "INSUFFICIENT_DATA" })));
    expect(await call(sns(m))).toMatchObject({ status: 200, body: { accepted: 0 } });
    expect(queue.messages).toHaveLength(0);
  });

  it("rejects a bad signature with 403 and queues nothing", async () => {
    const good = await signer.sign(signer.notification(cloudWatchAlarm()));
    const tampered = { ...good, Message: JSON.stringify(cloudWatchAlarm({ NewStateValue: "OK" })) };
    expect((await call(sns(tampered))).status).toBe(403);
    expect(queue.messages).toHaveLength(0);
  });

  it("rejects raw message delivery (no envelope to verify) and a bad loudness rule", async () => {
    expect((await call(sns(cloudWatchAlarm()))).status).toBe(400);
    const m = await signer.sign(signer.notification(cloudWatchAlarm()));
    expect((await call(sns(m, { query: "?level=loud" }))).status).toBe(400);
    expect(queue.messages).toHaveLength(0);
  });
});

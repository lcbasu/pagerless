import { describe, expect, it } from "vitest";
import { OPENSSL_CERT_PEM, OPENSSL_SPKI_HEX } from "./fixtures/openssl-cert.js";
import {
  createSnsVerifier,
  isAwsCertUrl,
  isAwsSubscribeUrl,
  pemToDer,
  SnsEnvelope,
  spkiFromCert,
  stringToSign,
} from "./sns.js";
import { CERT_URL, SnsSigner } from "./testing.js";

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

describe("certificate parsing", () => {
  it("reads the public key out of a real openssl certificate", () => {
    expect(hex(spkiFromCert(pemToDer(OPENSSL_CERT_PEM)))).toBe(OPENSSL_SPKI_HEX);
  });

  it("rejects garbage", () => {
    expect(() => pemToDer("hello")).toThrow(/not PEM/);
    expect(() => spkiFromCert(new Uint8Array([0x30, 0x05, 0x01]))).toThrow(/truncated/);
  });
});

describe("URL checks", () => {
  it("accepts only https://sns.<region>.amazonaws.com/….pem for certificates", () => {
    expect(isAwsCertUrl(CERT_URL)).toBe(true);
    expect(isAwsCertUrl("https://sns.cn-north-1.amazonaws.com.cn/x.pem")).toBe(true);
    for (const bad of [
      "http://sns.us-east-1.amazonaws.com/x.pem",
      "https://sns.us-east-1.amazonaws.com.evil.com/x.pem",
      "https://evil.com/sns.us-east-1.amazonaws.com/x.pem",
      "https://s3.us-east-1.amazonaws.com/x.pem",
      "https://sns.us-east-1.amazonaws.com:8443/x.pem",
      "https://a:b@sns.us-east-1.amazonaws.com/x.pem",
      "https://sns.us-east-1.amazonaws.com/x.txt",
      "not a url",
    ]) {
      expect(isAwsCertUrl(bad), bad).toBe(false);
    }
  });

  it("follows a SubscribeURL only on an SNS host", () => {
    expect(isAwsSubscribeUrl("https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=t")).toBe(true);
    expect(isAwsSubscribeUrl("https://example.com/?Action=ConfirmSubscription")).toBe(false);
    expect(isAwsSubscribeUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
  });
});

describe("stringToSign", () => {
  it("leaves Subject out when it is absent, in AWS's field order", () => {
    const m = SnsEnvelope.parse({
      Type: "Notification",
      MessageId: "m1",
      TopicArn: "t",
      Message: "hi",
      Timestamp: "ts",
      SignatureVersion: "2",
      Signature: "s",
      SigningCertURL: CERT_URL,
    });
    expect(stringToSign(m)).toBe("Message\nhi\nMessageId\nm1\nTimestamp\nts\nTopicArn\nt\nType\nNotification\n");
  });
});

describe("signature verification", () => {
  const now = () => 1_760_000_000_000;

  it.each(["1", "2"] as const)("accepts a message signed with SignatureVersion %s", async (v) => {
    const signer = await SnsSigner.create();
    const verify = createSnsVerifier({ fetch: signer.fetch, now });
    const m = SnsEnvelope.parse(await signer.sign(signer.notification({ hello: 1 }), v));
    expect(await verify(m)).toEqual({ ok: true });
    // Certificates are cached per isolate.
    expect(await verify(m)).toEqual({ ok: true });
    expect(signer.fetched).toEqual([CERT_URL]);
  });

  it("rejects a tampered message, a wrong version and a foreign key", async () => {
    const signer = await SnsSigner.create();
    const other = await SnsSigner.create();
    const verify = createSnsVerifier({ fetch: signer.fetch, now });
    const good = await signer.sign(signer.notification({ hello: 1 }));
    expect(await verify(SnsEnvelope.parse({ ...good, Message: '{"hello":2}' }))).toEqual({
      ok: false,
      reason: "signature",
    });
    expect(await verify(SnsEnvelope.parse({ ...good, SignatureVersion: "1" }))).toEqual({
      ok: false,
      reason: "signature",
    });
    const forged = await other.sign(signer.notification({ hello: 1 }));
    expect(await verify(SnsEnvelope.parse(forged))).toEqual({ ok: false, reason: "signature" });
  });

  it("never fetches a certificate from a non-AWS URL", async () => {
    const signer = await SnsSigner.create();
    const verify = createSnsVerifier({ fetch: signer.fetch, now });
    const m = await signer.sign({ ...signer.notification({}), SigningCertURL: "https://evil.example/cert.pem" });
    expect(await verify(SnsEnvelope.parse(m))).toEqual({ ok: false, reason: "cert_url" });
    expect(signer.fetched).toEqual([]);
  });

  it("reports an unreachable or broken certificate", async () => {
    const signer = await SnsSigner.create();
    const m = SnsEnvelope.parse(await signer.sign(signer.notification({})));
    const down = createSnsVerifier({ fetch: async () => new Response("", { status: 500 }), now });
    expect(await down(m)).toEqual({ ok: false, reason: "cert_fetch" });
    const junk = createSnsVerifier({ fetch: async () => new Response("not a cert"), now });
    expect(await junk(m)).toEqual({ ok: false, reason: "cert" });
  });
});

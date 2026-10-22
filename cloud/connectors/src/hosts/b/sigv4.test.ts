import { describe, expect, it } from "vitest";
import { amzDate, signV4 } from "./sigv4.js";

/**
 * Vectors from the AWS SigV4 test suite (as published in github.com/awslabs/aws-c-auth,
 * tests/aws-signing-test-suite/v4): credentials AKIDEXAMPLE / wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY,
 * us-east-1, service "service", 2015-08-30T12:36:00Z.
 */
const credentials = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
const now = Date.UTC(2015, 7, 30, 12, 36, 0);
const base = { region: "us-east-1", service: "service", credentials, now };

describe("signV4 (AWS test suite)", () => {
  it("formats x-amz-date", () => {
    expect(amzDate(now)).toBe("20150830T123600Z");
  });

  it("get-vanilla", async () => {
    const h = await signV4({ ...base, method: "GET", url: "https://example.amazonaws.com/", headers: {}, body: "" });
    expect(h["x-amz-date"]).toBe("20150830T123600Z");
    expect(h.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    );
  });

  it("get-vanilla-query-order-key-case", async () => {
    const h = await signV4({
      ...base,
      method: "GET",
      url: "https://example.amazonaws.com/?Param2=value2&Param1=value1",
      headers: {},
      body: "",
    });
    expect(h.authorization).toContain("Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500");
  });

  it("post-x-www-form-urlencoded (signed body hash header)", async () => {
    const h = await signV4({
      ...base,
      method: "POST",
      url: "https://example.amazonaws.com/",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": "13",
        "x-amz-content-sha256": "9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e",
      },
      body: "Param1=value1",
    });
    expect(h.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=content-length;content-type;host;x-amz-content-sha256;x-amz-date, Signature=d3875051da38690788ef43de4db0d8f280229d82040bfac253562e56c3f20e0b",
    );
  });

  it("adds and signs the session token for temporary credentials", async () => {
    const h = await signV4({
      ...base,
      credentials: { ...credentials, sessionToken: "TOKEN" },
      method: "GET",
      url: "https://example.amazonaws.com/",
      headers: {},
      body: "",
    });
    expect(h["x-amz-security-token"]).toBe("TOKEN");
    expect(h.authorization).toContain("SignedHeaders=host;x-amz-date;x-amz-security-token,");
  });
});

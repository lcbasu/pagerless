import { describe, expect, it } from "vitest";
import { channel, ctxFor, fakeFetch, request } from "../testkit.js";
import { buildEmailContent, emailAdapter, parseFrom } from "./email.js";

const email = channel("email", {});

describe("email content", () => {
  it("links each button and escapes HTML", () => {
    const c = buildEmailContent(request(email, { body: "<script>x</script>" }));
    expect(c.to).toBe("maya@example.com");
    expect(c.text).toContain("Approve: https://app.pagerless.dev/p/prb_1?do=approve");
    expect(c.text).toContain("Take over: https://app.pagerless.dev/p/prb_1?do=take_over");
    expect(c.html).toContain("&lt;script&gt;");
    expect(c.html).not.toContain("<script>");
  });

  // Demo (22 Oct): the email repeated the long push text and ended "Needs you now". Glance rule: the
  // subject is the push title, the body one line, then the buttons; nothing after them.
  it("is the subject, one line and the buttons", () => {
    const c = buildEmailContent(
      request(email, { title: "Payments failing · Maya's Shop", body: "Since the 10:17 update. Undo it?" }),
    );
    expect(c.subject).toBe("Payments failing · Maya's Shop");
    expect(c.text).toBe(
      "Since the 10:17 update. Undo it?\n\n" +
        "Approve: https://app.pagerless.dev/p/prb_1?do=approve\n" +
        "Take over: https://app.pagerless.dev/p/prb_1?do=take_over",
    );
    expect(c.html).not.toContain("Needs you now");
  });

  it("keeps the subject on one line", () => {
    expect(buildEmailContent(request(email, { title: "a\r\nBcc: x@y.z" })).subject).toBe("a Bcc: x@y.z");
  });

  it("parses a From header", () => {
    expect(parseFrom("Pagerless <a@b.c>")).toEqual({ Email: "a@b.c", Name: "Pagerless" });
    expect(parseFrom("a@b.c")).toEqual({ Email: "a@b.c" });
  });
});

describe("email send", () => {
  it("uses the Mailpit HTTP send API locally", async () => {
    const f = fakeFetch([{ status: 200, body: { ID: "mp1" } }]);
    const out = await emailAdapter.send(
      request(email),
      ctxFor(
        { EMAIL_MODE: "mailpit", MAILPIT_URL: "http://localhost:8025", EMAIL_FROM: "Pagerless <a@pagerless.local>" },
        f.fn,
      ),
    );
    expect(out).toEqual({ providerId: "mp1" });
    expect(f.calls).toMatchSnapshot();
  });

  it("uses Resend in production", async () => {
    const f = fakeFetch([{ status: 200, body: { id: "re_1" } }]);
    const out = await emailAdapter.send(
      request(channel("email", { to: "oncall@example.com" })),
      ctxFor(
        {
          EMAIL_MODE: "resend",
          SECRET_RESEND_API_KEY_PLATFORM: "re_SECRETKEY",
          EMAIL_FROM: "Pagerless <a@pagerless.dev>",
        },
        f.fn,
      ),
    );
    expect(out).toEqual({ providerId: "re_1" });
    expect(f.calls[0]?.url).toBe("https://api.resend.com/emails");
    expect(f.calls[0]?.headers.authorization).toBe("Bearer re_SECRETKEY");
    expect(JSON.parse(f.calls[0]?.body ?? "{}").to).toEqual(["oncall@example.com"]);
  });

  it.each([
    [422, { name: "validation_error", message: "Invalid `to` field." }, /could not be sent: Invalid `to` field/],
    [401, { message: "API key is invalid" }, /our bug/],
    [429, { message: "slow down" }, /limiting/],
    [500, {}, /trouble/],
  ])("maps Resend %i", async (status, body, text) => {
    const f = fakeFetch([{ status, body }]);
    await expect(
      emailAdapter.send(request(email), ctxFor({ EMAIL_MODE: "resend", SECRET_RESEND_API_KEY_PLATFORM: "k123" }, f.fn)),
    ).rejects.toThrow(text);
  });

  it("refuses a bad address without calling the provider", async () => {
    const f = fakeFetch();
    await expect(
      emailAdapter.send(request(channel("email", { to: "nope" })), ctxFor({ EMAIL_MODE: "mailpit" }, f.fn)),
    ).rejects.toThrow(/looks wrong/);
    expect(f.calls).toHaveLength(0);
  });
});

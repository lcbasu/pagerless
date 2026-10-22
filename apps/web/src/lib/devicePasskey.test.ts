import { describe, expect, it } from "vitest";
import { deviceLabel } from "./devicePasskey";

describe("deviceLabel", () => {
  it("names the device in plain words", () => {
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe("This Mac");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("This iPhone");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 15; Pixel 9)")).toBe("This phone");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("This PC");
    expect(deviceLabel("")).toBe("This device");
  });
});

import { isPrivateEndpoint } from "@school-os/contract";
import { describe, expect, it } from "vitest";

import { RETRY_DELAYS, nextRetry, verifyWebhook, webhookHeaders } from "./webhooks.ts";

// Test vector from the Standard Webhooks reference libraries.
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const ID = "msg_p5jXN8AQM9LWM0D4loKWxJek";
const TS = 1614265330;
const BODY = '{"test": 2432232314}';

describe("webhook signatures (#34)", () => {
  it("matches the Standard Webhooks reference signature", async () => {
    const h = await webhookHeaders([SECRET], ID, TS, BODY);
    expect(h["webhook-signature"]).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("signs with both secrets while rotating, and receivers accept either", async () => {
    const next = "whsec_" + btoa("a-new-secret-for-rotation-32byte");
    const h = await webhookHeaders([SECRET, next], ID, TS, BODY);
    expect(h["webhook-signature"].split(" ")).toHaveLength(2);
    expect(await verifyWebhook(SECRET, h, BODY, TS)).toBe(true);
    expect(await verifyWebhook(next, h, BODY, TS)).toBe(true);
  });

  it("rejects a changed body and an old timestamp", async () => {
    const h = await webhookHeaders([SECRET], ID, TS, BODY);
    expect(await verifyWebhook(SECRET, h, BODY + " ", TS)).toBe(false);
    expect(await verifyWebhook(SECRET, h, BODY, TS + 301)).toBe(false);
  });
});

describe("webhook retries (#34)", () => {
  it("backs off with jitter for about 3 days, then gives up", () => {
    const total = RETRY_DELAYS.reduce((a, b) => a + b, 0);
    expect(total / 86400).toBeGreaterThan(2.9);
    expect(total / 86400).toBeLessThan(3.5);
    expect(nextRetry(1, () => 0)).toBe(4);
    expect(nextRetry(1, () => 1)).toBe(6);
    expect(nextRetry(RETRY_DELAYS.length + 1)).toBeNull();
  });
});

describe("private endpoints (#34)", () => {
  it.each([
    "http://localhost:3000/hook",
    "http://127.0.0.1/hook",
    "https://10.0.0.5/hook",
    "https://172.20.1.1/hook",
    "https://192.168.1.10/hook",
    "https://169.254.169.254/latest",
    "https://100.71.0.1/hook",
    "https://[::1]/hook",
    "https://[fd00::1]/hook",
    "https://printer.local/hook",
    "not a url",
  ])("blocks %s", (url) => expect(isPrivateEndpoint(url)).toBe(true));

  it.each(["https://hooks.zapier.com/abc", "https://8.8.8.8/x", "https://172.32.0.1/x"])(
    "allows %s",
    (url) => expect(isPrivateEndpoint(url)).toBe(false),
  );
});

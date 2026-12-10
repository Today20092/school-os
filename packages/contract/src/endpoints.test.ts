import { describe, expect, it } from "vitest";
import { PushSubscription } from "./schemas.ts";

describe("push subscriptions", () => {
  const keys = { p256dh: "k", auth: "a" };
  it.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost:5432/x",
    "https://10.0.0.5/x",
    // A public name can resolve to the server's own network, so only push services pass.
    "https://internal.attacker.example/x",
    "https://fcm.googleapis.com.attacker.example/x",
    "https://evilpush.apple.com.example/x",
    "https://notpush.apple.com/x",
  ])("refuses %s, which is not a browser push service", (endpoint) => {
    expect(PushSubscription.safeParse({ endpoint, keys }).success).toBe(false);
  });
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ])("accepts %s", (endpoint) => {
    expect(PushSubscription.safeParse({ endpoint, keys }).success).toBe(true);
  });
});

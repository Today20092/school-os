import { describe, expect, it, vi } from "vitest";
import { tellHost } from "./feedback.ts";
import { log } from "./log.ts";
import type { EmailSender } from "./notifications.ts";

describe("tellHost", () => {
  it("emails the host the school's ID, never the note", async () => {
    const email = vi.fn<EmailSender>(async () => {});
    await tellHost(email, "host@example.org", "oak");
    expect(email).toHaveBeenCalledWith({
      to: "host@example.org",
      subject: "New feedback for school-os (oak)",
      text: "Someone at oak sent feedback. Read it with: school-os feedback",
    });
  });

  it("sends nothing without HOST_EMAIL or email set up", async () => {
    const email = vi.fn<EmailSender>(async () => {});
    await tellHost(email, undefined, "oak");
    await tellHost(undefined, "host@example.org", "oak");
    expect(email).not.toHaveBeenCalled();
  });

  it("logs a failed email instead of failing the note", async () => {
    const error = vi.spyOn(log, "error").mockReturnValue(true);
    await tellHost(async () => Promise.reject(new Error("smtp down")), "host@example.org", "oak");
    expect(error).toHaveBeenCalledWith("feedback email to host failed", expect.anything());
    error.mockRestore();
  });
});

import { describe, expect, it } from "vitest";
import { quietMinutes } from "./quiet-hours.ts";

const at = (time: string) => `2026-12-09T${time}:00`;

describe("quietMinutes", () => {
  it("counts to the next morning when the hours cross midnight", () => {
    const night = { kind: "daily", from: "21:00", to: "07:00" } as const;
    expect(quietMinutes(night, at("20:59"))).toBe(0);
    expect(quietMinutes(night, at("21:00"))).toBe(600);
    expect(quietMinutes(night, at("23:59"))).toBe(421);
    expect(quietMinutes(night, at("00:00"))).toBe(420);
    expect(quietMinutes(night, at("06:59"))).toBe(1);
    expect(quietMinutes(night, at("07:00"))).toBe(0);
  });

  it("counts within one day, for someone who works nights", () => {
    const day = { kind: "daily", from: "08:00", to: "16:00" } as const;
    expect(quietMinutes(day, at("07:59"))).toBe(0);
    expect(quietMinutes(day, at("08:00"))).toBe(480);
    expect(quietMinutes(day, at("15:30"))).toBe(30);
    expect(quietMinutes(day, at("16:00"))).toBe(0);
    expect(quietMinutes(day, at("23:00"))).toBe(0);
  });

  it("never waits when turned off", () => {
    expect(quietMinutes({ kind: "off" }, at("03:00"))).toBe(0);
  });
});

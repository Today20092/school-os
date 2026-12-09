import { smsSegments } from "@workspace/contract"
import { describe, expect, it } from "vitest"

describe("smsSegments", () => {
  it("fits 160 plain characters in one segment and splits at 153", () => {
    expect(smsSegments("a".repeat(160))).toMatchObject({
      encoding: "gsm",
      segments: 1,
    })
    expect(smsSegments("a".repeat(161)).segments).toBe(2)
    expect(smsSegments("a".repeat(307)).segments).toBe(3)
  })

  it("counts extension characters as two", () => {
    expect(smsSegments("€".repeat(80))).toMatchObject({
      length: 160,
      segments: 1,
    })
  })

  it("switches Arabic or emoji to Unicode: 70 per segment, 67 when split", () => {
    expect(smsSegments("م".repeat(70))).toMatchObject({
      encoding: "unicode",
      segments: 1,
    })
    expect(smsSegments("م".repeat(71)).segments).toBe(2)
    expect(smsSegments("School closed 🌀").encoding).toBe("unicode")
    expect(smsSegments("").segments).toBe(0)
  })
})

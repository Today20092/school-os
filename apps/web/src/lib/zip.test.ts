import { describe, expect, it } from "vitest"

import { crc32, zip } from "./zip"

describe("zip", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926)
  })

  it("writes local headers, a central directory and the end record", async () => {
    const bytes = new Uint8Array(
      await zip({ "a.csv": "x,y\r\n", "عربي.csv": "١" }).arrayBuffer()
    )
    const view = new DataView(bytes.buffer)
    expect(view.getUint32(0, true)).toBe(0x04034b50)
    const end = bytes.length - 22
    expect(view.getUint32(end, true)).toBe(0x06054b50)
    expect(view.getUint16(end + 10, true)).toBe(2)
    const cdOffset = view.getUint32(end + 16, true)
    expect(view.getUint32(cdOffset, true)).toBe(0x02014b50)
    expect(new TextDecoder().decode(bytes.slice(30, 35))).toBe("a.csv")
  })
})

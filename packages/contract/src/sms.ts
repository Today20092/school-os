// GSM 03.38 basic set plus the extension table (each extension character costs two).
const GSM =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
const GSM_EXT = "^{}\\[~]|€\f"

/** Rough cost of one SMS segment in US dollars (Twilio US, 2026). Shown as an estimate. */
export const SMS_COST_PER_SEGMENT = 0.0083

/**
 * How many SMS segments a text needs. Plain text fits 160 characters in one
 * segment (153 each when split); any other character, including Arabic, switches
 * the whole text to Unicode: 70 (67 when split).
 */
export function smsSegments(text: string) {
  const chars = [...text]
  const gsm = chars.every((c) => GSM.includes(c) || GSM_EXT.includes(c))
  const length = gsm
    ? chars.reduce((n, c) => n + (GSM_EXT.includes(c) ? 2 : 1), 0)
    : chars.reduce((n, c) => n + (c.length > 1 ? 2 : 1), 0)
  const single = gsm ? 160 : 70
  const multi = gsm ? 153 : 67
  const segments =
    length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi)
  return {
    encoding: gsm ? ("gsm" as const) : ("unicode" as const),
    length,
    single,
    segments,
  }
}

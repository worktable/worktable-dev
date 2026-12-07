// ============================================================
// QR codes in HTML Docs
// ============================================================
//
// A page shows a QR code with an empty svg element, the way it names an icon
// (html-icons.ts):
//
// - <svg data-qr="https://example.com/book"></svg> draws that address,
//   wherever the page is served.
// - <svg data-qr="share"></svg> draws the address of the share link a visitor
//   opened the page with. Anywhere else it stays empty.
//
// The code is dark squares on white with the four-square margin scanners
// need, in a square view box, so it scales to whatever size the page gives
// it. Like an icon, the element keeps everything the page wrote on it, and
// an svg with content is the page's own drawing and stays.

import { encode } from "uqr"
import { applySpanEdits } from "./html-media-sources.ts"
import { emptySvgElements, type IconElement } from "./html-icons.ts"

/** The clear margin a scanner needs around a code, in squares. */
const QUIET_ZONE = 4

/** Codes past this many on one page stay empty. */
const MAX_CODES = 50

/** Longer addresses make codes too dense to scan from a slide. */
const MAX_ADDRESS = 1_000

/** Changes whenever how codes are drawn changes, for frame revisions. */
export const HTML_QR_VERSION = "qr-2"

const HINT = /data-qr/i

/** The address an element asks for, or null when it asks for none we draw. */
function addressFor(value: string, share: string | null): string | null {
  const written = value.trim()
  if (written.toLowerCase() === "share") return share
  if (written.length > MAX_ADDRESS) return null
  try {
    const url = new URL(written)
    return url.protocol === "https:" || url.protocol === "http:"
      ? written
      : null
  } catch {
    return null
  }
}

/** The code's squares as one path, inside its margin. */
function codePath(address: string): { size: number; d: string } {
  const { size, data } = encode(address, { ecc: "M", border: 0 })
  let d = ""
  for (let y = 0; y < size; y++) {
    const row = data[y]!
    for (let x = 0; x < size; x++) {
      if (!row[x]) continue
      let length = 1
      while (x + length < size && row[x + length]) length++
      d += `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h${length}v1h-${length}z`
      x += length - 1
    }
  }
  return { size: size + QUIET_ZONE * 2, d }
}

function drawn(element: IconElement, address: string): string {
  const { size, d } = codePath(address)
  const has = (name: string) => name in element.attributes
  const added: string[] = []
  if (!has("viewbox")) added.push(` viewBox="0 0 ${size} ${size}"`)
  if (!has("role")) added.push(` role="img"`)
  if (!has("aria-label") && !has("aria-labelledby"))
    added.push(` aria-label="QR code"`)
  const open = element.openTag.replace(/\s*\/?\s*>$/, "")
  return `${open}${added.join("")}><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`
}

/**
 * The page with each QR code it asks for drawn in. `share` is the address of
 * the share link the page is being served through, if it is.
 */
export function expandHtmlQr(html: string, share: string | null): string {
  if (!HINT.test(html)) return html
  const edits: Array<{ at: number; length: number; text: string }> = []
  for (const element of emptySvgElements(html, "data-qr", MAX_CODES)) {
    const address = addressFor(element.name, share)
    if (!address) continue
    let text: string
    try {
      text = drawn(element, address)
    } catch {
      // More bytes than a code holds, such as a long address in another
      // script: the spot stays empty and the page still opens.
      continue
    }
    edits.push({ at: element.at, length: element.end - element.at, text })
  }
  return edits.length === 0 ? html : applySpanEdits(html, edits)
}

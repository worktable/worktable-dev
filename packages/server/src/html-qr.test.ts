import { describe, expect, it } from "bun:test"
import { expandHtmlQr } from "./html-qr.ts"

const path = (html: string) => /<path d="([^"]+)"/.exec(html)?.[1]

describe("QR codes in HTML Docs", () => {
  it("draws an address, or the share link serving the page, as a square code with its margin", () => {
    const page = expandHtmlQr(
      `<p>Book</p><svg data-qr="https://example.com/book" class="qr" width="160"></svg>`,
      null
    )
    // The page's own attributes stay; the code fills a square view box on white.
    expect(page).toMatch(
      /^<p>Book<\/p><svg data-qr="https:\/\/example.com\/book" class="qr" width="160" viewBox="0 0 (\d+) \1" role="img" aria-label="QR code"><rect width="\1" height="\1" fill="#fff"\/><path d="M[^"]+" fill="#000"\/><\/svg>$/
    )
    const share = "https://share.example.test/k7q2/x4ptw8zrnc"
    expect(path(expandHtmlQr(`<svg data-qr="share"/>`, share))).toBe(
      path(expandHtmlQr(`<svg data-qr="${share}"></svg>`, null))
    )
  })

  it("leaves anything it doesn't draw as the page wrote it", () => {
    for (const html of [
      // Outside a share link there is no share address.
      `<svg data-qr="share"></svg>`,
      `<svg data-qr="javascript:alert(1)"></svg>`,
      `<svg data-qr="not an address"></svg>`,
      `<svg data-qr="https://example.com/${"a".repeat(1_000)}"></svg>`,
      // Under the length limit, but more bytes than a code holds.
      `<svg data-qr="https://example.com/${"界".repeat(900)}"></svg>`,
      // An svg with content is the page's own drawing.
      `<svg data-qr="https://example.com"><circle r="4"/></svg>`,
      `<script>const qr = '<svg data-qr="https://example.com"></svg>'</script>`,
    ])
      expect(expandHtmlQr(html, null)).toBe(html)
  })
})

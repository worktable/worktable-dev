import { describe, expect, it } from "bun:test"
import { pdfReader } from "./pdf-contents-reader.ts"
import { smallPdf } from "./test-support/small-pdf.ts"

describe("a PDF's contents", () => {
  it("names a page that is only a picture, keeps text pages beside it, and says nothing of an empty page", async () => {
    const output = await pdfReader.read(
      smallPdf([
        { text: "Signed contract, page one" },
        { picture: true },
        { blank: true },
        { text: "Schedule of payments" },
      ])
    )
    expect(output.parts.map((part) => [part.label, part.text])).toEqual([
      ["Page 1", expect.stringContaining("Signed contract")],
      ["Page 2", ""],
      ["Page 3", ""],
      ["Page 4", expect.stringContaining("Schedule of payments")],
    ])
    expect(output.gaps).toEqual([
      { where: "Page 2", why: expect.stringContaining("doesn't read text from pictures") },
    ])
  })
})

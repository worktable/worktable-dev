import { describe, expect, it } from "bun:test"
import fc from "fast-check"
import {
  analyzeDocumentPath,
} from "./document-path.ts"

describe("document path authority", () => {

  it("rejects unsafe encodings, separators, dot segments, and malformed Unicode", () => {
    let excessiveEncoding = "%2e%2e"
    for (let pass = 0; pass < 32; pass += 1) {
      excessiveEncoding = excessiveEncoding.replaceAll("%", "%25")
    }
    const fixedCases = [
      "../secret",
      "%2e%2e/secret",
      "%252e%252e/secret",
      "%2525252525252e%2525252525252e/secret",
      "safe%2f..%2fsecret",
      "safe\\..\\secret",
      "notes/x\ud800",
      "notes/x\udc00",
      `notes/${excessiveEncoding}`,
      `${"safe/".repeat(1_000)}leaf`,
    ]
    for (const path of fixedCases) {
      expect(analyzeDocumentPath(path).safe).toBe(false)
    }

    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-z][a-z0-9-]{0,19}$/), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.constantFrom("", ".", "..", "%2e%2e", "a%2fb", "a\\b"),
        (safeSegments, unsafeSegment) => {
          const candidate = [...safeSegments, unsafeSegment].join("/")
          expect(analyzeDocumentPath(candidate).safe).toBe(false)
        }
      )
    )
  })
})

import { describe, expect, it } from "bun:test"
import { fileMediaTypesWhere } from "./file-types"

describe("the file type table", () => {
  it("keeps the shared-page images the Cloud gateway accepts", () => {
    // The Cloud gateway enforces this same set, so it changes only with it.
    expect(fileMediaTypesWhere("share", "inline")).toEqual([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
    ])
  })
})

import { describe, expect, test } from "bun:test"
import { viewerAssetPath } from "./viewer-frame-protocol"

describe("what a viewer frame may ask its page for", () => {
  test("its own public files by plain name, never a path", () => {
    expect(
      viewerAssetPath({ kind: "cmaps", name: "Adobe-Japan1-0.bcmap" })
    ).toBe("cmaps/Adobe-Japan1-0.bcmap")
    for (const request of [
      { kind: "cmaps", name: "../secret" },
      { kind: "cmaps", name: "a/b" },
      { kind: "cmaps", name: ".env" },
      { kind: "cmaps", name: "a..b" },
      { kind: "../api", name: "file" },
      { kind: "", name: "file" },
      { kind: "cmaps", name: "" },
    ]) {
      expect(viewerAssetPath(request)).toBeNull()
    }
  })
})

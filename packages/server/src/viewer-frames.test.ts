import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  resetViewerFramesForTests,
  viewerFileResponse,
  viewerFrameResponse,
} from "./viewer-frames.ts"

const POLICY = "sandbox allow-scripts; default-src 'none'; connect-src 'none'"
let dir: string

function writeViewer(policy: unknown) {
  mkdirSync(join(dir, "pdf/files/cmaps"), { recursive: true })
  writeFileSync(
    join(dir, "pdf/frame.html"),
    "<!doctype html><title>PDF</title>"
  )
  writeFileSync(join(dir, "pdf/policy.json"), JSON.stringify(policy))
  writeFileSync(join(dir, "pdf/files/cmaps/Adobe-Japan1-0.bcmap"), "cmap")
  writeFileSync(join(dir, "secret.txt"), "outside the viewer's files")
}
const get = (path: string) => new Request(`http://worktable.test${path}`)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "viewer-frames-"))
  process.env["WORKTABLE_VIEWERS_DIR"] = dir
  resetViewerFramesForTests()
})
afterEach(() => {
  delete process.env["WORKTABLE_VIEWERS_DIR"]
  delete process.env["WORKTABLE_VIEWER_PDF"]
  resetViewerFramesForTests()
  rmSync(dir, { recursive: true, force: true })
})

describe("viewer frames", () => {
  it("sends a frame only under the policy that takes its origin away", async () => {
    writeViewer({ csp: POLICY })
    const frame = await viewerFrameResponse("pdf", get("/api/viewers/pdf"))
    expect(frame.status).toBe(200)
    expect(frame.headers.get("Content-Security-Policy")).toBe(POLICY)
    expect(frame.headers.get("X-Content-Type-Options")).toBe("nosniff")
    expect(await frame.text()).toContain("<title>PDF</title>")
    // A build this server can't name is checked again, never kept for good.
    expect(frame.headers.get("Cache-Control")).toBe("private, no-cache")
    const again = await viewerFrameResponse(
      "pdf",
      new Request("http://worktable.test/api/viewers/pdf", {
        headers: { "If-None-Match": frame.headers.get("ETag")! },
      })
    )
    expect(again.status).toBe(304)

    // No policy, or one that would leave the frame the app's origin: no frame.
    for (const policy of [{}, { csp: "default-src 'none'" }, "not an object"]) {
      writeViewer(policy)
      const refused = await viewerFrameResponse("pdf", get("/api/viewers/pdf"))
      expect(refused.status).toBe(404)
    }
    expect(
      (await viewerFrameResponse("docx", get("/api/viewers/docx"))).status
    ).toBe(404)

    // A viewer's own files are served by plain name, and nothing beside them.
    const file = (kind: string, name: string) =>
      viewerFileResponse("pdf", kind, name, get("/"))
    expect((await file("cmaps", "Adobe-Japan1-0.bcmap")).status).toBe(200)
    expect((await file("..", "secret.txt")).status).toBe(404)
    expect((await file("cmaps", "../../secret.txt")).status).toBe(404)
  })
})

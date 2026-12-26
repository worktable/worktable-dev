import {
  previewTest as test,
} from "./test-support/synthetic-preview.ts"
import { describe, expect } from "bun:test"
import sharp from "sharp"
import {
  emptyQuickdrawDocument,
  type QuickdrawDocument,
} from "@worktable/types"
import { renderDrawing } from "./drawing-render.ts"
import { type DrawingShape } from "./drawing-geometry.ts"

const base = { typeName: "shape" as const, x: 20, y: 20, rot: 0, z: 0 }
function board(...shapes: DrawingShape[]): QuickdrawDocument {
  const doc = emptyQuickdrawDocument("Synthetic preview")
  for (const shape of shapes) doc.snapshot.document.store[shape.id] = shape
  return doc
}
const box: DrawingShape = {
  ...base,
  id: "box",
  type: "geo",
  props: {
    geo: "rectangle",
    w: 200,
    h: 100,
    color: "blue",
    size: "m",
    dash: "solid",
    fill: "solid",
    font: "sans",
    label: "Browser → API",
  },
}

describe("headless drawing previews", () => {
  test("includes embedded images and safely escapes labels without fetching resources", async () => {
    const doc = board(
      {
        ...base,
        id: "image",
        type: "image",
        props: { w: 100, h: 100, assetId: "asset" },
      },
      {
        ...box,
        id: "label",
        y: 140,
        props: { ...box.props, label: '<script>alert("x")</script>' },
      }
    )
    const png = await sharp({
      create: { width: 2, height: 2, channels: 4, background: "red" },
    })
      .png()
      .toBuffer()
    doc.snapshot.document.store.asset = {
      id: "asset",
      typeName: "asset",
      w: 2,
      h: 2,
      src: `data:image/png;base64,${png.toString("base64")}`,
    }
    const svg = Buffer.from(
      (await renderDrawing(doc, { format: "svg" })).data,
      "base64"
    ).toString()
    expect(svg).toContain('href="data:image/png;base64,')
    expect(svg).not.toContain("<script>")
    expect(svg).toContain("&lt;script&gt;")
    expect((await renderDrawing(doc)).mimeType).toBe("image/png")
    doc.snapshot.document.store.asset.src = "https://example.com/image.png"
    await expect(renderDrawing(doc)).rejects.toThrow(
      "Invalid drawing image asset"
    )
  })
})

import { describe, expect, it } from "bun:test"
import { Hono } from "hono"
import { compressApiResponse } from "./http-compression"

const content = { content: Array.from({ length: 500 }, (_, i) => `Paragraph ${i}`) }
function fixture() {
  const app = new Hono()
  app.use("*", compressApiResponse)
  app.get("/doc", (c) => {
    c.header("Vary", "Origin")
    c.header("Cache-Control", "private, no-cache")
    c.header("ETag", '"revision-1"')
    return c.json(content)
  })
  app.get("/small", (c) => c.json({ ok: true }))
  app.get("/events", (c) => c.body("data: hello\n\n", 200, { "Content-Type": "text/event-stream" }))
  app.get("/api/mcp", (c) => c.json(content))
  app.get("/unchanged", (c) => c.json(content, 200, { "Cache-Control": "private, no-transform" }))
  app.get("/denied", (c) => c.json(content, 401))
  app.get("/html", (c) => c.html("<p>HTML document</p>".repeat(500), 200, {
    "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'",
    "X-Content-Type-Options": "nosniff",
  }))
  return app
}

describe("API response compression", () => {
  it("leaves small bodies, event streams, MCP, errors and no-transform responses alone", async () => {
    for (const path of ["/small", "/events", "/api/mcp", "/unchanged", "/denied"]) {
      const response = await fixture().request(path, { headers: { "Accept-Encoding": "gzip" } })
      expect(response.headers.has("Content-Encoding")).toBe(false)
      expect((await response.text()).length).toBeGreaterThan(0)
    }
    const response = await fixture().request("/doc", { method: "HEAD", headers: { "Accept-Encoding": "gzip" } })
    expect(response.headers.has("Content-Encoding")).toBe(false)
    expect(await response.text()).toBe("")
  })
})

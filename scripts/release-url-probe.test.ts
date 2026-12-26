import { expect, test } from "bun:test"
import { probeReleaseUrls } from "./release-url-probe"

test("falls back to a bounded range when HEAD is unsupported and fails closed on broken routes", async () => {
  let range = ""
  await probeReleaseUrls(["https://example.test/archive"], {
    attempts: 1,
    fetch: async (_input, init) => {
      if (init?.method === "HEAD") return new Response(null, { status: 405 })
      range = new Headers(init?.headers).get("range") ?? ""
      return new Response("x", { status: 206 })
    },
  })
  expect(range).toBe("bytes=0-0")
  await expect(
    probeReleaseUrls(["https://example.test/missing"], {
      attempts: 1,
      fetch: async () =>
        new Response("Not an archive", {
          headers: { "content-type": "text/html" },
        }),
    })
  ).rejects.toThrow("did not become available")
})

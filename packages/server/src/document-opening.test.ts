import { afterEach, beforeEach, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import {
  injectDocumentOpening,
  OPENING_DATA_MARKER,
  OPENING_VIEW_MARKER,
} from "./document-opening.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { writeSpace } from "./store.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { createToken } from "./token-store.ts"
import {
  invalidateServerSettingsCache,
} from "./settings-store.ts"

let root: string
const shell = `<html><head>${OPENING_DATA_MARKER}</head><body>${OPENING_VIEW_MARKER}<main></main></body></html>`
const url = "http://localhost/spaces/preview/documents/doc"
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-opening-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(join(root, "app"))
  invalidateServerSettingsCache()
  await ensureWorkspaceManifest()
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "preview",
    name: "Preview",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
  await mkdir(join(root, "spaces/preview/docs"), { recursive: true })
  await writeFile(
    join(root, "spaces/preview/docs/doc.json"),
    JSON.stringify(
      Array.from({ length: 200 }, (_, i) => ({
        id: `p-${i}`,
        type: "paragraph",
        content: [
          {
            type: "text",
            text: `Saved paragraph ${i} </script><script>alert(1)</script>`,
            styles: {},
          },
        ],
      }))
    )
  )
})
afterEach(async () => {
  setWorkspaceRootOverride(null)
  invalidateServerSettingsCache()
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

it("puts bounded, escaped reading content in the initial HTML without starting an editor", async () => {
  const html = await injectDocumentOpening(new Request(url), shell)
  expect(html).toContain("Saved paragraph 0")
  expect(html).toContain("Saved paragraph 79")
  expect(html).not.toContain("Saved paragraph 80")
  expect(html).not.toContain("<script>alert(1)</script>")
  const raw = html!.match(
    /<script id="worktable-opening-data" type="application\/json">(.*?)<\/script>/s
  )![1]
  const data = JSON.parse(raw)
  expect(data.pathname).toBe("/spaces/preview/documents/doc")
  expect(data.html).toContain("&lt;/script&gt;")
  expect(html).toContain(
    `<div id="worktable-opening-preview">${data.html}</div>`
  )

  await writeFile(
    join(root, "spaces/preview/docs/readme.md"),
    "# Readable heading\n\n<script>alert(1)</script>"
  )
  const markdown = await injectDocumentOpening(
    new Request(url.replace(/doc$/, "readme")),
    shell
  )
  expect(markdown).toContain("<h1>Readable heading</h1>")
  expect(markdown).not.toContain("<script>alert(1)</script>")
})

it("never embeds private content for cross-origin, signed-out, invalid or under-scoped requests", async () => {
  for (const request of [
    new Request(url, {
      headers: {
        Origin: "http://foreign.test",
        "Sec-Fetch-Site": "cross-site",
      },
    }),
    new Request(url, { headers: { Authorization: "Bearer invalid" } }),
    new Request(url.replace("localhost", "192.168.1.30")),
    // Reading a Doc's content needs both scopes.
    ...(await Promise.all(
      ["documents:read", "docs:read"].map(async (scope) => {
        const { token } = await createToken({ agent: "preview-test", scopes: [scope] })
        return new Request(url, { headers: { Authorization: `Bearer ${token}` } })
      })
    )),
  ])
    expect(await injectDocumentOpening(request, shell)).toBeNull()
})

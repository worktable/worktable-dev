import { extname, join, normalize } from "node:path"

// Serves the built shell (`bun run build:shell`) under the packaged content
// security policy, so browser tests exercise what Desktop ships.
const shellRoot = join(import.meta.dir, "../dist/shell")
const port = Number(process.env["WORKTABLE_DESKTOP_UI_PORT"] ?? "15321")
const config = await Bun.file(
  join(import.meta.dir, "../src-tauri/tauri.conf.json")
).json()
const contentSecurityPolicy: string = config.app.security.csp
const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
}

if (!(await Bun.file(join(shellRoot, "index.html")).exists()))
  throw new Error("Build the shell first: bun run build:shell")

Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request) {
    const url = new URL(request.url)
    const relative = normalize(
      decodeURIComponent(
        url.pathname === "/" ? "index.html" : url.pathname.slice(1)
      )
    )
    if (relative.startsWith("..") || relative.startsWith("/"))
      return new Response("Not found", { status: 404 })
    const file = Bun.file(join(shellRoot, relative))
    if (!(await file.exists()))
      return new Response("Not found", { status: 404 })
    return new Response(file, {
      headers: {
        "Content-Security-Policy": contentSecurityPolicy,
        "Content-Type":
          contentTypes[extname(relative)] ?? "application/octet-stream",
      },
    })
  },
})

console.log(`Desktop shell test server listening on http://127.0.0.1:${port}`)

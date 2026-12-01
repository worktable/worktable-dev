import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

// The router is copied into Cloud's gateway, a Cloudflare Worker that has
// none of Node's modules and none of Worktable's other packages. Its source
// may import only its own files.
const root = join(import.meta.dir, "..")

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : []
  })
}

describe("the router package stays portable", () => {
  it("imports only its own files", () => {
    const outside: string[] = []
    for (const file of sourceFiles(join(root, "src"))) {
      const text = readFileSync(file, "utf8")
      const specifiers = [
        ...text.matchAll(/\b(?:import|export)\b[^"'`;]*?\bfrom\s*["']([^"']+)["']/g),
        ...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
        ...text.matchAll(/^\s*import\s*["']([^"']+)["']/gm),
      ].map((match) => match[1]!)
      for (const specifier of specifiers)
        if (!specifier.startsWith("./") && !specifier.startsWith("../"))
          outside.push(`${file.slice(root.length + 1)}: ${specifier}`)
    }
    expect(outside).toEqual([])
  })

  it("depends on no package at run time and on no Worktable package at all", () => {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(manifest.dependencies ?? {}).toEqual({})
    expect(manifest.peerDependencies ?? {}).toEqual({})
    expect(Object.keys(manifest.devDependencies ?? {}).filter((name) => name.startsWith("@worktable/"))).toEqual([])
  })
})

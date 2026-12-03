import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { routingBridgeProgram } from "./mcp-client.ts"

// Claude Code gives a stdio server about 2.5 s to answer its first message.
// The routing bridge fits on a busy laptop only while its start path leaves
// the server runtime and the rest of the CLI to be loaded later, so these
// read the modules each entry loads before it runs, as Bun would.

const root = join(import.meta.dir, "..", "..", "..")
const transpiler = new Bun.Transpiler({ loader: "ts" })

/** This repository's files an entry imports statically, following re-exports and leaving dynamic imports. */
function loadedBeforeRunning(entry: string): Set<string> {
  const seen = new Set<string>()
  const pending = [entry]
  while (pending.length > 0) {
    const file = pending.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    if (!/\.[cm]?tsx?$/.test(file)) continue
    for (const { kind, path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
      if (kind !== "import-statement" || path.startsWith("node:") || path.startsWith("bun:")) continue
      const resolved = Bun.resolveSync(path, dirname(file))
      if (!resolved.includes("/node_modules/") && resolved.startsWith(root)) pending.push(resolved)
    }
  }
  return new Set([...seen].map((file) => relative(root, file)))
}

describe("the routing bridge's start", () => {
  test("the entry point loads nothing before it picks a path", () => {
    expect([...loadedBeforeRunning(join(import.meta.dir, "main.ts"))].sort()).toEqual([
      "apps/cli/src/main.ts",
      "packages/server/src/contents-protocol.ts",
    ])
  })

  test("answering a program loads neither the server runtime nor the rest of the CLI", () => {
    const loaded = loadedBeforeRunning(join(import.meta.dir, "mcp-client.ts"))
    expect(loaded.has("apps/cli/src/router-bridge.ts")).toBe(true)
    for (const heavy of [
      "packages/server/src/runtime.ts",
      "packages/server/src/index.ts",
      "packages/server/src/mcp/index.ts",
      "packages/server/src/mcp/in-process.ts",
      "apps/cli/src/index.ts",
      "apps/cli/src/config.ts",
    ]) {
      expect(loaded.has(heavy)).toBe(false)
    }
  })

  test("only the whole `mcp --client <program>` command takes it", () => {
    expect(routingBridgeProgram(["mcp", "--client", "codex"])).toBe("codex")
    expect(routingBridgeProgram(["mcp", "--client=claude-code"])).toBe("claude-code")
    // The full CLI answers these, with its usage errors and help.
    expect(routingBridgeProgram(["mcp", "--client", "cursor"])).toBeNull()
    expect(routingBridgeProgram(["mcp", "--client", "codex", "--help"])).toBeNull()
    expect(routingBridgeProgram(["mcp", "status"])).toBeNull()
  })
})

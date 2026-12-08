import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  assertNoBuiltinDefaultReexports,
  builtinReexportsPlugin,
} from "./builtin-reexports"

test("a bytecode build makes Markdown files when vfile loads lazily", async () => {
  const root = mkdtempSync(join(tmpdir(), "worktable-bytecode-vfile-"))
  try {
    // As the share page does: the Markdown renderer loads on first use.
    const vfile = Bun.resolveSync(
      "vfile",
      resolve(import.meta.dir, "../packages/ui")
    )
    writeFileSync(
      join(root, "markdown.ts"),
      `import { VFile } from ${JSON.stringify(vfile)}
      export function file() { const f = new VFile({ path: "a/b.md" }); return [typeof f.cwd, f.basename] }`
    )
    writeFileSync(
      join(root, "entry.ts"),
      `const { file } = await import("./markdown.ts")
      console.log(JSON.stringify(file()))`
    )
    const executable = join(root, "markdown-runtime")
    const result = await Bun.build({
      entrypoints: [join(root, "entry.ts")],
      compile: { outfile: executable },
      bytecode: true,
      format: "esm",
      plugins: [builtinReexportsPlugin],
    })
    expect(result.success).toBe(true)
    await assertNoBuiltinDefaultReexports(executable)
    const child = Bun.spawn([executable], { stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect(stderr).toBe("")
    expect(code).toBe(0)
    expect(JSON.parse(stdout)).toEqual(["string", "b.md"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

import type { BunPlugin } from "bun"

// Bun 1.3.14's bytecode build loses a Node built-in's default when a module
// re-exports it (`export { default as x } from "node:process"`) and is loaded
// lazily: the bundle keeps `import { default as default110 } from "process"`
// but the name is undefined at run time, so the first call throws a
// ReferenceError. vfile does this, which broke every text Doc's share page in
// the CLI build. Importing the default first and exporting a binding survives.

const REEXPORT =
  /export\s*\{\s*default\s+as\s+(\w+)\s*\}\s*from\s*(['"])(node:[\w/]+)\2;?/g

export function rewriteBuiltinDefaultReexports(source: string): string {
  return source.replace(
    REEXPORT,
    (_match, name: string, _quote: string, specifier: string) =>
      `import builtin_default_${name} from "${specifier}";\nexport const ${name} = builtin_default_${name};`
  )
}

export const builtinReexportsPlugin: BunPlugin = {
  name: "worktable-builtin-default-reexports",
  setup(build) {
    build.onLoad(
      { filter: /vfile\/lib\/min(?:path|proc)\.js$/ },
      async (args) => {
        const source = await Bun.file(args.path).text()
        const contents = rewriteBuiltinDefaultReexports(source)
        if (contents === source)
          throw new Error(`Review ${args.path}: no built-in re-export found`)
        return { contents, loader: "js" }
      }
    )
  },
}

// What the bytecode bundle keeps for such a re-export. Any left means another
// package does it too and needs the rewrite above.
const BROKEN = /import \{ default as default\d+ \} from "[\w:/]+"/

export async function assertNoBuiltinDefaultReexports(
  executable: string
): Promise<void> {
  const bytes = Buffer.from(await Bun.file(executable).arrayBuffer())
  const marker = Buffer.from("import { default as default")
  for (
    let at = bytes.indexOf(marker);
    at !== -1;
    at = bytes.indexOf(marker, at + 1)
  ) {
    const text = bytes.subarray(at, at + 120).toString("latin1")
    const found = BROKEN.exec(text)
    if (found)
      throw new Error(
        `${executable} re-exports a built-in's default, which Bun's bytecode build breaks: ${found[0]}`
      )
  }
}

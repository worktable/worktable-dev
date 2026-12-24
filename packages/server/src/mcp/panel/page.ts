// The page code the panel's loader asks for (mcp-router's panel-page.ts). The
// web build makes it beside the app, under `panel/`: a manifest, and modules
// the loader can run without an address of their own.

import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { fulfillProductFont, productFontAssets } from "../../product-fonts.ts"
import { getStaticAssetsInfo } from "../../static-assets.ts"

interface PanelManifest {
  build: string
  entry: string
  css: string
  /** Every module, with the ones it can't run without. */
  modules: Record<string, string[]>
}

interface PanelCode {
  /** With the start of the code: which build it is. */
  build?: string
  entry?: string
  css?: string
  chunks: { name: string; code: string }[]
}

let found: { dir: string; manifest: PanelManifest } | null | undefined

function panelFolder(): string | null {
  const override = process.env["WORKTABLE_PANEL_DIR"]?.trim()
  if (override) return override
  const { staticDir } = getStaticAssetsInfo()
  return staticDir ? join(staticDir, "panel") : null
}

/** This server's panel build, or null when it has none, as in development. */
export async function panelBuild(): Promise<{
  dir: string
  manifest: PanelManifest
} | null> {
  if (found !== undefined) return found
  const dir = panelFolder()
  const file = dir && join(dir, "manifest.json")
  found =
    dir && file && existsSync(file)
      ? {
          dir,
          manifest: JSON.parse(await readFile(file, "utf8")) as PanelManifest,
        }
      : null
  return found
}

export function resetPanelBuildForTests(): void {
  found = undefined
}

/** A module and everything it can't run without. */
function closure(manifest: PanelManifest, name: string): Set<string> {
  const all = new Set<string>()
  const visit = (module: string) => {
    if (all.has(module)) return
    all.add(module)
    for (const needed of manifest.modules[module] ?? []) visit(needed)
  }
  visit(name)
  return all
}

/**
 * Worktable's own font as a module, empty where this installation has none. It
 * isn't part of the web build, and an app may refuse to load it another way.
 */
const FONT_MODULE = "product-font.js"
async function fontModule(): Promise<{ name: string; code: string }> {
  const asset = productFontAssets()[0]
  const bytes = asset && (await fulfillProductFont(asset.id))
  const base64 = bytes ? Buffer.from(bytes).toString("base64") : ""
  return {
    name: FONT_MODULE,
    code: `System.register([],function(e){return{setters:[],execute:function(){e("default","${base64}")}}})`,
  }
}

/**
 * `app`, the code every panel starts with, or `chunk/<name>`, a part a page
 * asks for when it needs it. Null for anything else.
 */
export async function panelCode(what: string): Promise<PanelCode | null> {
  const build = await panelBuild()
  if (!build) return null
  const { dir, manifest } = build
  const read = async (names: Iterable<string>) =>
    Promise.all(
      [...names].map(async (name) => ({
        name,
        code: await readFile(join(dir, "modules", name), "utf8"),
      }))
    )
  const start = closure(manifest, manifest.entry)
  if (what === "app") {
    return {
      build: manifest.build,
      entry: manifest.entry,
      css: await readFile(join(dir, manifest.css), "utf8"),
      chunks: [...(await read(start)), await fontModule()],
    }
  }
  const name = /^chunk\/([^/]+)$/.exec(what)?.[1]
  if (!name || !Object.hasOwn(manifest.modules, name)) return null
  return {
    chunks: await read(
      [...closure(manifest, name)].filter((module) => !start.has(module))
    ),
  }
}

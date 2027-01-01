// The panel a chat app opens (src/panel): the web app's own pages, built a
// second time into `dist/client/panel` for a place with no address to load
// them from. The server hands the modules out through the agent's connection
// (packages/server/src/mcp/panel/page.ts), and the panel's loader runs them.

import { createHash } from "node:crypto"
import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import { browserNotices } from "../../scripts/browser-notices"
import { blocknoteHoverRule } from "./blocknote-hover-rule"
import { sharedIconChunk } from "./shared-icon-chunk"

const MODULES = "modules/"
const STYLES = "panel.css"

const base = (file: string) => file.slice(file.lastIndexOf("/") + 1)

/** The app's fonts are added from their bytes instead (src/panel/fonts.ts). */
function noFontFaces(): Plugin {
  return {
    name: "worktable-panel-no-font-faces",
    enforce: "pre",
    transform(code, id) {
      if (!/\/src\/styles\/app\.css(?:\?|$)/.test(id)) return
      return { code: code.replace(/@font-face\s*\{[^}]*\}/g, ""), map: null }
    },
  }
}

/**
 * The app's sheets and bars keep clear of the device's edges. Here the edges
 * are the chat app's bars, which src/panel/host.ts measures.
 */
function hostInsets(): Plugin {
  return {
    name: "worktable-panel-host-insets",
    apply: "build",
    generateBundle: {
      // Once the one style sheet is in the bundle, before it is hashed.
      order: "post",
      handler(_options, bundle) {
        for (const file of Object.values(bundle)) {
          if (file.type !== "asset" || !file.fileName.endsWith(".css")) continue
          file.source = String(file.source).replace(
            /env\(safe-area-inset-(top|right|bottom|left)(?:,\s*0(?:px)?)?\)/g,
            "var(--host-inset-$1,0px)"
          )
        }
      },
    },
  }
}

/** Which kind of document each of these shows (src/lib/document-renderers.tsx). */
const RENDERERS: Record<string, string> = {
  "guest-home": "home",
  "guest-threads": "threads",
  "doc-document": "doc",
  "html-document": "html",
  "drawing-document": "quickdraw",
}

/** What the server reads: the modules, what each needs, and one build id. */
function panelManifest(): Plugin {
  return {
    name: "worktable-panel-manifest",
    apply: "build",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const modules: Record<string, string[]> = {}
        const renderers: Record<string, string> = {}
        let entry = ""
        const hash = createHash("sha256")
        for (const file of Object.values(bundle)) {
          if (file.type === "chunk") {
            modules[base(file.fileName)] = file.imports.map(base)
            if (file.isEntry) entry = base(file.fileName)
            const shows = RENDERERS[file.name]
            if (shows) renderers[shows] = base(file.fileName)
          }
          hash.update(file.type === "chunk" ? file.code : file.source)
        }
        this.emitFile({
          type: "asset",
          fileName: "manifest.json",
          source: JSON.stringify({
            // The same code is the same build, so a panel's kept copy of it
            // outlives releases that didn't change it.
            build: hash.digest("hex").slice(0, 16),
            entry,
            css: STYLES,
            modules,
            renderers,
          }),
        })
      },
    },
  }
}

const iconChunk = sharedIconChunk()

export default defineConfig({
  // The style sheet holds the classes of every page under this folder.
  root: __dirname,
  publicDir: false,
  define: {
    __WORKTABLE_BUILD_ID__: JSON.stringify("panel"),
    __WORKTABLE_AGENT_LOGO_BASE__: JSON.stringify("/agent-logos/"),
  },
  build: {
    outDir: path.resolve(__dirname, "dist/client/panel"),
    emptyOutDir: true,
    // One style sheet, and every picture inside the code that shows it.
    cssCodeSplit: false,
    assetsInlineLimit: () => true,
    modulePreload: false,
    rollupOptions: {
      input: path.resolve(__dirname, "src/panel/main.tsx"),
      output: {
        format: "system",
        entryFileNames: `${MODULES}[name]-[hash].js`,
        chunkFileNames: `${MODULES}[name]-[hash].js`,
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css"))
            ? STYLES
            : "assets/[name]-[hash][extname]",
        manualChunks: (id, graph) =>
          iconChunk(id, graph) ??
          // The icons a Space can choose from, together: each on its own
          // would be a call through the chat app.
          (id.includes("/lucide-react/dist/esm/") ? "icons" : undefined),
        onlyExplicitManualChunks: true,
      },
    },
  },
  plugins: [
    noFontFaces(),
    react(),
    blocknoteHoverRule(),
    tailwindcss(),
    browserNotices(),
    hostInsets(),
    panelManifest(),
  ],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
    // As in vite.config.ts.
    dedupe: [
      "@base-ui/react",
      "prosemirror-model",
      "prosemirror-state",
      "prosemirror-view",
      "prosemirror-transform",
      "yjs",
      "y-prosemirror",
    ],
  },
})

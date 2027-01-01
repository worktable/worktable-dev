import { randomUUID } from "node:crypto"
import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin, type ProxyOptions } from "vite"
import { precompressAssets } from "./precompress-assets"
import { agentLogoAssets } from "./agent-logo-assets"
import { sharedIconChunk } from "./shared-icon-chunk"
import { helpChunk } from "./help-chunk"
import { blocknoteHoverRule } from "./blocknote-hover-rule"
import { viewerFrames } from "./viewer-frames"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import { THEME_SHELL_COLORS } from "@worktable/ui/theme"
import { browserNotices } from "../../scripts/browser-notices"

const apiPort = process.env.WORKTABLE_API_PORT ?? "7480"
const apiTarget = process.env.WORKTABLE_API_URL ?? `http://localhost:${apiPort}`
const wsTarget = apiTarget.replace(/^http/, "ws")

export const devServerProxy = {
  // Preserve the browser-facing Host so same-origin writes stay same-origin
  // at the API. Vite's string shorthand rewrites Host but retains Origin.
  "/api": {
    target: apiTarget,
    changeOrigin: false,
    configure(proxy) {
      // WebKit needs the length before it will seek. Node already decoded
      // chunked framing. Restore only the size of this exact playback body.
      proxy.on("proxyRes", (response, request, downstream) => {
        const { headers, statusCode } = response
        const length = headers["x-worktable-media-length"]
        delete headers["x-worktable-media-length"]
        if (
          typeof length !== "string" ||
          !/^[1-9]\d*$/.test(length) ||
          !Number.isSafeInteger(Number(length)) ||
          request.method !== "GET" ||
          !request.url?.split("?")[0]?.endsWith("/playback") ||
          (statusCode !== 200 && statusCode !== 206) ||
          headers["content-encoding"] ||
          headers["transfer-encoding"] !== "chunked"
        )
          return
        delete headers["transfer-encoding"]
        headers["content-length"] = length
        response.once("aborted", () => downstream.destroy())
      })
    },
  } satisfies ProxyOptions,
  "/worktable-preview/fonts": { target: apiTarget, changeOrigin: false },
  "/auth": { target: apiTarget, changeOrigin: false },
  "/public/share/thread": { target: apiTarget, changeOrigin: false },
  "/ws": { target: wsTarget, ws: true },
  "/yjs": { target: wsTarget, ws: true },
}

export const webManifest = {
  name: "Worktable",
  short_name: "Worktable",
  description:
    "AI agent workspace — dashboards, docs, and data your agents can control",
  theme_color: THEME_SHELL_COLORS.dark,
  background_color: THEME_SHELL_COLORS.dark,
  display: "standalone",
  lang: "en",
  start_url: "/",
  scope: "/",
  icons: [
    {
      src: "pwa-64x64.png",
      sizes: "64x64",
      type: "image/png",
    },
    {
      src: "pwa-192x192.png",
      sizes: "192x192",
      type: "image/png",
    },
    {
      src: "pwa-512x512.png",
      sizes: "512x512",
      type: "image/png",
    },
    {
      src: "maskable-icon-512x512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ],
}

// Installable web app metadata. Worktable has no service worker.
function webAppManifest(): Plugin {
  return {
    name: "worktable-web-app-manifest",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "client",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.webmanifest",
        source: JSON.stringify(webManifest),
      })
    },
  }
}

// Rollup splits each small shared control when a viewer gains another
// caller. Group the actions already on every app sidebar separately from
// the reading controls shared by Docs, files and Threads.
function controlsChunk(id: string) {
  // The sidebar and the phone's page menu draw the same icons. Keep the
  // glyphs, colors and agent logos in the sidebar's existing avatar chunk.
  if (
    id.endsWith("/apps/web/src/components/identity-icons.tsx") ||
    id.endsWith("/apps/web/src/lib/agent-logos.ts") ||
    id.endsWith("/apps/web/src/lib/recognition.ts") ||
    id.endsWith("/apps/web/src/lib/icons.tsx") ||
    id.endsWith("/apps/web/src/lib/popular-icons.ts") ||
    id.endsWith("/packages/types/src/agent-platforms.ts")
  )
    return "identity-icons"
  if (
    id.endsWith("/apps/web/src/components/docs/rename-dialog.tsx") ||
    id.endsWith("/apps/web/src/components/spaces/share-space-action.tsx") ||
    id.endsWith("/apps/web/src/hooks/use-new-doc.ts") ||
    id.endsWith("/apps/web/src/hooks/use-stable-callback.ts") ||
    id.endsWith("/apps/web/src/lib/clipboard.ts") ||
    id.endsWith("/apps/web/src/lib/new-items.ts") ||
    id.endsWith("/apps/web/src/lib/recent-list.ts") ||
    id.endsWith("/apps/web/src/lib/recent-opens.ts") ||
    id.endsWith("/apps/web/src/lib/message-openings.ts") ||
    id.endsWith("/packages/types/src/library-key.ts")
  )
    return "sidebar-actions"
  // What Home, Space Home, folders and All Spaces are made of.
  if (
    /\/apps\/web\/src\/components\/home\/(?:archiving|doc-card|home-cards|home-latest|home-sections|space-groups)\.tsx$/.test(
      id
    ) ||
    id.endsWith("/packages/ui/src/components/empty-place.tsx") ||
    id.endsWith("/packages/ui/src/components/fade-row.tsx") ||
    id.endsWith("/apps/web/src/lib/archiving.ts") ||
    id.endsWith("/apps/web/src/lib/home-visit.ts") ||
    id.endsWith("/apps/web/src/lib/latest-docs.ts") ||
    id.endsWith("/packages/ui/src/lib/motion.ts")
  )
    return "home-parts"
  // Fields and the small pieces most pages share, already with every sidebar.
  if (
    /\/@base-ui\/react\/(?:collapsible|csp-provider|field|input|internals\/(?:csp-context|field-[^/]+|form-context|labelable-provider))\//.test(
      id
    ) ||
    /\/packages\/ui\/src\/components\/(?:collapsible|empty|input|input-group|textarea)\.tsx$/.test(
      id
    ) ||
    /\/@base-ui\/(?:react\/utils\/(?:collapsibleOpenStateMapping|scrollEdges|styles)|utils\/(?:clamp|isElementDisabled))\.mjs$/.test(
      id
    ) ||
    id.endsWith("/packages/ui/src/hooks/use-scroll-fade-x.ts") ||
    id.endsWith("/apps/web/src/lib/activity-format.ts")
  )
    return "fields"
  if (
    id.endsWith("/packages/ui/src/components/responsive-dialog.tsx") ||
    id.endsWith("/packages/ui/src/components/drawer.tsx")
  )
    return "responsive-dialog"
  if (
    id.endsWith("/apps/web/src/components/document/data-tooltip.tsx") ||
    id.endsWith("/apps/web/src/components/document/doc-details.tsx") ||
    id.endsWith("/apps/web/src/components/document/doc-icon-button.tsx") ||
    id.endsWith("/apps/web/src/components/viewer/image-view-control.tsx") ||
    id.endsWith("/apps/web/src/components/document/viewable-image.tsx") ||
    id.endsWith("/apps/web/src/lib/viewable-images.ts") ||
    id.endsWith("/apps/web/src/components/document/markdown-link-context.ts") ||
    id.endsWith("/apps/web/src/lib/file-source-url.ts") ||
    id.endsWith("/apps/web/src/lib/external-links.ts") ||
    id.endsWith("/apps/web/src/lib/file-preview-text.ts") ||
    id.endsWith("/packages/types/src/markdown.ts") ||
    id.endsWith("/packages/ui/src/components/spinner.tsx")
  )
    return "reading-controls"
}

const iconChunk = sharedIconChunk()

// One id per build. The client compiles it in; the server reports the id of
// the build it serves (build-id.txt beside the assets), so an open tab can
// tell when Worktable was updated under it. Release builds use their source
// commit, so the same source gives the same id; other builds get a fresh one.
// Vite evaluates this file again for each environment it builds. Each build
// takes its define from its own evaluation but shares the plugins of the
// first, so the id is kept in process.env for every later evaluation to reuse.
const buildId =
  process.env["WORKTABLE_BUILD_ID"]?.trim() ||
  process.env["WORKTABLE_PUBLIC_SOURCE_COMMIT"]?.trim() ||
  randomUUID()
process.env["WORKTABLE_BUILD_ID"] = buildId

function buildIdFile(): Plugin {
  return {
    name: "worktable-build-id",
    apply: "build",
    generateBundle() {
      if (this.environment?.name !== "client") return
      this.emitFile({
        type: "asset",
        fileName: "build-id.txt",
        source: buildId,
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  define: { __WORKTABLE_BUILD_ID__: JSON.stringify(buildId) },
  build: {
    manifest: true,
    rollupOptions: {
      output: {
        manualChunks: (id, graph) =>
          helpChunk(id) ?? controlsChunk(id) ?? iconChunk(id, graph),
        onlyExplicitManualChunks: true,
      },
    },
  },
  plugins: [
    // TanStack Start must come before react plugin
    tanstackStart({
      spa: {
        enabled: true,
      },
    }),
    react(),
    blocknoteHoverRule(),
    tailwindcss(),
    browserNotices(),
    buildIdFile(),
    agentLogoAssets(),
    viewerFrames(),
    webAppManifest(),
    precompressAssets(),
  ],
  // Keep the dynamic catalog out of the dev prebundle. Otherwise esbuild
  // splits the static icon barrel into thousands of shared chunks, making
  // ordinary named icon imports fetch the entire catalog during startup.
  optimizeDeps: { exclude: ["lucide-react/dynamic.mjs"] },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    // ProseMirror and Yjs rely on singletons; a second copy in the module
    // graph breaks the BlockNote editor (seen as dup-ProseMirror in dev).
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
  server: {
    // Extra hostnames the dev server should answer to, e.g. a reverse-proxied domain
    allowedHosts:
      process.env.DEV_ALLOWED_HOSTS?.split(",")
        .map((h) => h.trim())
        .filter(Boolean) ?? [],
    proxy: devServerProxy,
  },
})

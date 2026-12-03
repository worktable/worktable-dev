import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

const root = fileURLToPath(new URL(".", import.meta.url))
const tauriConfig = JSON.parse(
  readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8")
) as { app: { security: { devCsp: string } } }

/** The nonce the development policy allows for Vite's own inline tags. */
export const DEV_NONCE = "worktable-shell-dev"

const generalSans = fileURLToPath(
  new URL("fonts/general-sans-variable.woff2", import.meta.url)
)

// General Sans is supplied separately (fonts/README.md). Development without
// it loads the font from its publisher; packaged builds always use the local
// file, which `verify-fonts` requires before a build.
function developmentFont(): Plugin {
  return {
    name: "worktable-shell-development-font",
    apply: "serve",
    enforce: "pre",
    transform(_code, id) {
      if (!id.endsWith("/fonts/general-sans.css") || existsSync(generalSans))
        return null
      return {
        code: '@import url("https://api.fontshare.com/v2/css?f[]=general-sans@1&display=swap");\n',
        map: null,
      }
    },
  }
}

export default defineConfig(({ command }) => ({
  root,
  plugins: [react(), tailwindcss(), developmentFont()],
  // The shell is bundled with the app and served by Tauri from its root.
  base: "/",
  publicDir: false,
  // Vite injects inline tags only while serving; they carry this nonce.
  html: command === "serve" ? { cspNonce: DEV_NONCE } : undefined,
  server: {
    host: "127.0.0.1",
    port: Number(process.env["WORKTABLE_DESKTOP_UI_PORT"] ?? "15321"),
    strictPort: true,
    headers: { "Content-Security-Policy": tauriConfig.app.security.devCsp },
  },
  build: {
    outDir: "../dist/shell",
    emptyOutDir: true,
    // Fonts and icons stay files so the policy never needs data: fonts.
    assetsInlineLimit: 0,
    modulePreload: false,
    reportCompressedSize: false,
  },
}))

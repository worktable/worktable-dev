import {
  readProductFontSource,
  stageProductFonts,
  verifyPackagedProductFonts,
} from "./product-fonts.ts"
import { fileURLToPath } from "node:url"
import { createHash } from "node:crypto"
import {
  cpSync,
  lstatSync,
  renameSync,
  closeSync,
  openSync,
  readSync,
  realpathSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path"
import type { ReleaseTarget } from "./release-targets"

const require = createRequire(import.meta.url)
export const PREVIEW_PLAYWRIGHT_VERSION = "1.65.2"
/** Playwright lists macOS downloads from mac14 on, but every macOS version
 * gets the same Chrome for Testing archive, built for macOS 13. */
export function previewHostPlatform(
  target: Pick<ReleaseTarget, "platform" | "arch">
): string {
  return target.platform === "darwin"
    ? `mac14${target.arch === "arm64" ? "-arm64" : ""}`
    : `ubuntu24.04-${target.arch}`
}
/** Where each Linux release keeps its browser. `worktable preview setup`
 * writes an AppArmor rule naming this path in every release, so an update
 * must not move it, whatever layout the upstream archive has. */
export const LINUX_PREVIEW_EXECUTABLES: Record<ReleaseTarget["arch"], string> =
  {
    x64: "browser/chrome-headless-shell-linux64/chrome-headless-shell",
    arm64: "browser/chrome-linux/headless_shell",
  }
function files(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })
}

/** Release-time only: normal archives carry the matching browser and JS driver. */
export async function stagePreviewRuntime(
  target: Pick<ReleaseTarget, "platform" | "arch">,
  destination: string,
  cache: string
): Promise<void> {
  const productFontsRoot = fileURLToPath(
    new URL("../apps/desktop/ui/fonts", import.meta.url)
  )
  readProductFontSource(productFontsRoot)
  const driverRoot = dirname(require.resolve("playwright-core/package.json"))
  const pkg = JSON.parse(readFileSync(join(driverRoot, "package.json"), "utf8"))
  if (pkg.version !== PREVIEW_PLAYWRIGHT_VERSION)
    throw new Error("Unreviewed preview browser driver version")
  const descriptor = JSON.parse(
    readFileSync(join(driverRoot, "browsers.json"), "utf8")
  ).browsers.find(
    (browser: { name: string }) => browser.name === "chromium-headless-shell"
  )
  const targetCache = join(cache, `${target.platform}-${target.arch}`)
  mkdirSync(targetCache, { recursive: true })
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: targetCache,
    PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: previewHostPlatform(target),
    PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS: "1", // Cross-target packaging; never changes runtime sandbox policy.
  }
  // Public release artifacts use the pinned upstream distribution endpoints.
  delete environment.PLAYWRIGHT_DOWNLOAD_HOST
  delete environment.PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST
  const child = Bun.spawn(
    [
      process.execPath,
      join(driverRoot, "cli.js"),
      "install",
      "chromium-headless-shell",
      "--no-progress",
    ],
    { env: environment, stdout: "inherit", stderr: "inherit" }
  )
  if ((await child.exited) !== 0)
    throw new Error(
      `Could not stage preview browser for ${target.platform}-${target.arch}`
    )
  const browserDirectory = readdirSync(targetCache).find(
    (name) => name === `chromium_headless_shell-${descriptor.revision}`
  )
  if (!browserDirectory)
    throw new Error(
      "Downloaded browser revision does not match the pinned driver"
    )
  const source = join(targetCache, browserDirectory)
  assemblePreviewRuntime(
    target,
    destination,
    driverRoot,
    source,
    productFontsRoot
  )
}

export function assemblePreviewRuntime(
  target: Pick<ReleaseTarget, "platform" | "arch">,
  destination: string,
  driverRoot: string,
  source: string,
  productFontsRoot?: string
): void {
  const pkg = JSON.parse(readFileSync(join(driverRoot, "package.json"), "utf8"))
  if (pkg.version !== PREVIEW_PLAYWRIGHT_VERSION)
    throw new Error("Unreviewed preview browser driver version")
  const descriptor = JSON.parse(
    readFileSync(join(driverRoot, "browsers.json"), "utf8")
  ).browsers.find(
    (browser: { name: string }) => browser.name === "chromium-headless-shell"
  )
  const executable = files(source).find((path) =>
    /\/chrome-headless-shell$/.test(path)
  )
  if (!executable)
    throw new Error(
      "Managed preview archive has no headless browser executable"
    )
  const root = join(destination, "preview-runtime")
  rmSync(root, { force: true, recursive: true })
  mkdirSync(root, { recursive: true })
  cpSync(driverRoot, join(root, "driver"), {
    recursive: true,
    dereference: true,
  })
  cpSync(source, join(root, "browser"), { recursive: true, dereference: true })
  let shipped = join(root, "browser", relative(source, executable))
  if (target.platform === "linux") {
    const kept = join(root, LINUX_PREVIEW_EXECUTABLES[target.arch])
    if (shipped !== kept) {
      if (existsSync(dirname(kept)))
        throw new Error("Preview browser path is already taken")
      renameSync(dirname(shipped), dirname(kept))
      renameSync(join(dirname(kept), basename(shipped)), kept)
      shipped = kept
    }
  }
  if (productFontsRoot) stageProductFonts(productFontsRoot, root)
  const digest = createHash("sha256")
    .update(readFileSync(executable))
    .digest("hex")
  const shippedFiles = files(root)
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify(
      {
        type: "worktable.preview-runtime",
        version: 1,
        playwrightVersion: pkg.version,
        browserRevision: descriptor.revision,
        browserVersion: descriptor.browserVersion,
        platform: target.platform,
        arch: target.arch,
        executable: relative(root, shipped),
        executableSha256: digest,
        installedBytes: shippedFiles.reduce(
          (total, path) => total + statSync(path).size,
          0
        ),
        driverSource: `https://github.com/microsoft/playwright/tree/v${pkg.version}`,
        browserSource: "https://chromium.googlesource.com/chromium/src/",
        licenses: shippedFiles
          .filter((path) => /(?:LICENSE|NOTICE|COPYING|CREDITS)/i.test(path))
          .map((path) => relative(root, path)),
      },
      null,
      2
    ) + "\n"
  )
  if (
    !existsSync(join(root, "driver", "LICENSE")) ||
    !shippedFiles.some((path) => path.endsWith("/LICENSE.headless_shell"))
  )
    throw new Error(
      "Managed preview runtime is missing upstream license notices"
    )
  if (productFontsRoot) verifyPreviewRuntime(root, target)
}

/** Validate extracted artifacts without executing a foreign target's browser or
 * requiring the separately supplied source font on the verification machine. */
export function verifyPreviewRuntime(
  runtimeRoot: string,
  target?: Pick<ReleaseTarget, "platform" | "arch">
): void {
  const root = realpathSync(runtimeRoot)
  const required = (path: unknown): string => {
    if (typeof path !== "string" || isAbsolute(path))
      throw new Error("Invalid preview runtime path")
    const absolute = resolve(root, path)
    if (!absolute.startsWith(root + sep))
      throw new Error("Preview runtime path escapes artifact")
    const actual = realpathSync(absolute)
    if (!actual.startsWith(root + sep) || !statSync(actual).isFile())
      throw new Error("Preview runtime file escapes artifact or is missing")
    return actual
  }
  const hash = (path: string): string => {
    const digest = createHash("sha256"),
      buffer = Buffer.alloc(1024 * 1024)
    const fd = openSync(path, "r")
    try {
      for (
        let size;
        (size = readSync(fd, buffer, 0, buffer.length, null)) > 0;
      )
        digest.update(buffer.subarray(0, size))
    } finally {
      closeSync(fd)
    }
    return digest.digest("hex")
  }
  const manifest = JSON.parse(readFileSync(required("manifest.json"), "utf8"))
  if (
    manifest.type !== "worktable.preview-runtime" ||
    manifest.version !== 1 ||
    manifest.playwrightVersion !== PREVIEW_PLAYWRIGHT_VERSION ||
    !["linux", "darwin"].includes(manifest.platform) ||
    !["x64", "arm64"].includes(manifest.arch) ||
    (target &&
      (manifest.platform !== target.platform || manifest.arch !== target.arch))
  )
    throw new Error("Preview runtime target or version mismatch")
  if (
    manifest.platform === "linux" &&
    manifest.executable !==
      LINUX_PREVIEW_EXECUTABLES[manifest.arch as ReleaseTarget["arch"]]
  )
    throw new Error("Preview browser moved from where AppArmor rules find it")
  const executable = required(manifest.executable)
  if (lstatSync(join(root, manifest.executable)).isSymbolicLink())
    throw new Error("Preview browser executable must not be a link")
  if (
    !(statSync(executable).mode & 0o111) ||
    hash(executable) !== manifest.executableSha256
  )
    throw new Error("Preview browser executable permission or hash mismatch")
  for (const path of [
    "driver/index.js",
    "driver/lib/bootstrap.js",
    "driver/lib/coreBundle.js",
    "driver/lib/utilsBundle.js",
    "driver/LICENSE",
    "driver/NOTICE",
    "driver/ThirdPartyNotices.txt",
  ])
    required(path)
  const driver = JSON.parse(
    readFileSync(required("driver/package.json"), "utf8")
  )
  const descriptor = JSON.parse(
    readFileSync(required("driver/browsers.json"), "utf8")
  ).browsers?.find(
    (entry: { name: string }) => entry.name === "chromium-headless-shell"
  )
  if (
    driver.version !== PREVIEW_PLAYWRIGHT_VERSION ||
    descriptor?.revision !== manifest.browserRevision ||
    descriptor?.browserVersion !== manifest.browserVersion
  )
    throw new Error("Preview driver and browser identity mismatch")
  if (
    !Array.isArray(manifest.licenses) ||
    !manifest.licenses.includes("driver/LICENSE") ||
    !manifest.licenses.some(
      (path: unknown) =>
        typeof path === "string" &&
        path.startsWith("browser/") &&
        path.endsWith("/LICENSE.headless_shell")
    )
  )
    throw new Error("Preview runtime license inventory is incomplete")
  for (const path of manifest.licenses) required(path)
  for (const path of [
    "fonts/manifest.json",
    "fonts/general-sans-variable.woff2",
    "fonts/GeneralSans-LICENSE.txt",
  ])
    required(path)
  verifyPackagedProductFonts(root)
}

if (import.meta.main) {
  const releaseRoot = process.argv[2]
  if (!releaseRoot)
    throw new Error(
      "Usage: bun scripts/preview-runtime.ts <extracted-release-root>"
    )
  const target = JSON.parse(
    readFileSync(join(releaseRoot, "manifest.json"), "utf8")
  )
  verifyPreviewRuntime(join(releaseRoot, "preview-runtime"), target)
}

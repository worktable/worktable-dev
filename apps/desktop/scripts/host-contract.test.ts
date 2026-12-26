import { describe, expect, test } from "bun:test"
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { verifyDesktopFonts } from "./verify-fonts"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

interface TauriConfig {
  productName: string
  identifier: string
  version: string
  app: {
    security: {
      capabilities: string[]
    }
    windows: unknown[]
  }
  plugins: {
    updater: {
      endpoints: string[]
      pubkey: string
    }
  }
}

interface Capability {
  identifier: string
  webviews: string[]
  permissions: string[]
  local?: boolean
  remote?: {
    urls: string[]
  }
}

interface DesktopPackage {
  version: string
}

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const repoRoot = resolve(appRoot, "../..")
const nativeRoot = join(appRoot, "src-tauri")
const config = JSON.parse(
  readFileSync(join(nativeRoot, "tauri.conf.json"), "utf8")
) as TauriConfig
const trustedShellCapability = JSON.parse(
  readFileSync(join(nativeRoot, "capabilities", "trusted-shell.json"), "utf8")
) as Capability
const workspaceChromeCapability = JSON.parse(
  readFileSync(
    join(nativeRoot, "capabilities", "workspace-window-chrome.json"),
    "utf8"
  )
) as Capability
const workspaceAgentSkillsCapability = JSON.parse(
  readFileSync(
    join(nativeRoot, "capabilities", "workspace-agent-skills.json"),
    "utf8"
  )
) as Capability
const workspaceUpdatesCapability = JSON.parse(
  readFileSync(
    join(nativeRoot, "capabilities", "workspace-desktop-updates.json"),
    "utf8"
  )
) as Capability
const workspaceSwitchCapability = JSON.parse(
  readFileSync(
    join(nativeRoot, "capabilities", "workspace-switch-worktable.json"),
    "utf8"
  )
) as Capability
const workspaceAgentOfferCapability = JSON.parse(
  readFileSync(
    join(nativeRoot, "capabilities", "workspace-agent-offer.json"),
    "utf8"
  )
) as Capability
const workspaceOpenExternalCapability = JSON.parse(
  readFileSync(
    join(nativeRoot, "capabilities", "workspace-open-external.json"),
    "utf8"
  )
) as Capability
const desktopPackage = JSON.parse(
  readFileSync(join(appRoot, "package.json"), "utf8")
) as DesktopPackage

describe("desktop package contracts", () => {
  test("uses one semantically parsed release identity", () => {
    const repoPackage = JSON.parse(
      readFileSync(join(repoRoot, "package.json"), "utf8")
    ) as { version: string }
    const cargo = Bun.TOML.parse(
      readFileSync(join(nativeRoot, "Cargo.toml"), "utf8")
    ) as { package: { version: string } }

    expect(config.productName).toBe("Worktable")
    expect(config.identifier).toBe("dev.worktable.desktop")
    expect(config.version).toBe(repoPackage.version)
    expect(desktopPackage.version).toBe(repoPackage.version)
    expect(cargo.package.version).toBe(repoPackage.version)
  })

  test("binds generated native command permissions to their exact surfaces", () => {
    expect(config.app.windows).toEqual([])
    expect(config.app.security.capabilities).toEqual([
      "trusted-shell",
      "workspace-window-chrome",
      "workspace-agent-skills",
      "workspace-desktop-updates",
      "workspace-switch-worktable",
      "workspace-agent-offer",
      "workspace-open-external",
    ])
    expect(trustedShellCapability.identifier).toBe("trusted-shell")
    expect(trustedShellCapability.webviews).toEqual(["trusted-shell"])
    expect(new Set(trustedShellCapability.permissions)).toEqual(
      new Set([
        "allow-desktop-shell-identity",
        "allow-desktop-agent-skills-preview",
        "allow-desktop-agent-skills-apply",
        "allow-desktop-bootstrap-state",
        "allow-desktop-updater-state",
        "allow-desktop-mark-shell-ready",
        "allow-desktop-check-for-updates",
        "allow-desktop-install-update",
        "allow-desktop-dismiss-update",
        "allow-desktop-open-update-download",
        "allow-desktop-select-connection-provider",
        "allow-desktop-start-cloud-connection",
        "allow-desktop-cancel-cloud-connection",
        "allow-desktop-start-self-hosted-connection",
        "allow-desktop-start-saved-connection",
        "allow-desktop-choose-workspace-folder",
        "allow-desktop-inspect-workspace",
        "allow-desktop-start-local-connection",
        "allow-desktop-use-existing-installation",
        "allow-desktop-retry-connection",
        "allow-desktop-restart-local-host",
        "allow-desktop-repair-local-authority",
        "allow-desktop-open-local-logs",
        "allow-desktop-change-connection",
        "allow-desktop-cloud-sign-out",
        "allow-desktop-cloud-end-session",
        "allow-desktop-remove-connection",
        "core:window:allow-start-dragging",
        "core:event:allow-listen",
        "core:event:allow-unlisten",
      ])
    )
    expect(workspaceChromeCapability.identifier).toBe("workspace-window-chrome")
    expect(workspaceChromeCapability.webviews).toEqual(["workspace"])
    expect(workspaceChromeCapability.local).toBe(false)
    expect(workspaceChromeCapability.remote).toEqual({
      urls: ["http://*:*/*", "https://*:*/*"],
    })
    expect(workspaceChromeCapability.permissions).toEqual([
      "core:window:allow-start-dragging",
      "allow-desktop-workspace-set-appearance",
    ])
    expect(workspaceAgentSkillsCapability).toMatchObject({
      identifier: "workspace-agent-skills",
      local: false,
      remote: {
        urls: [
          "http://127.0.0.1:*/*",
          "http://localhost:*/*",
          "http://[\\:\\:1]:*/*",
        ],
      },
      webviews: ["workspace"],
      permissions: [
        "allow-desktop-agent-skills-status",
        "allow-desktop-agent-skills-preview",
        "allow-desktop-agent-skills-apply",
      ],
    })
    // Desktop updates run from a local or Cloud page; Rust checks the page is
    // the active connection's origin and refuses a self-hosted page.
    expect(workspaceUpdatesCapability).toMatchObject({
      identifier: "workspace-desktop-updates",
      local: false,
      remote: { urls: ["http://*:*/*", "https://*:*/*"] },
      webviews: ["workspace"],
      permissions: [
        "allow-desktop-workspace-update-status",
        "allow-desktop-workspace-check-for-updates",
        "allow-desktop-workspace-restart-to-update",
        "allow-desktop-workspace-set-update-channel",
      ],
    })
    // Any active workspace page may ask for the chooser; Rust checks it is the
    // active connection's origin, and the command returns nothing. Listing
    // and opening this Mac's Worktables Rust allows only a local or Cloud page.
    expect(workspaceSwitchCapability).toMatchObject({
      identifier: "workspace-switch-worktable",
      local: false,
      remote: workspaceChromeCapability.remote,
      webviews: ["workspace"],
      permissions: [
        "allow-desktop-workspace-show-chooser",
        "allow-desktop-workspace-worktables",
        "allow-desktop-workspace-open-local",
        "allow-desktop-workspace-open-cloud",
        "allow-desktop-workspace-open-folder",
      ],
    })
    for (const permission of workspaceSwitchCapability.permissions) {
      expect(trustedShellCapability.permissions).not.toContain(permission)
    }
    // Only the active local workspace page answers the agent offer.
    expect(workspaceAgentOfferCapability).toMatchObject({
      identifier: "workspace-agent-offer",
      local: false,
      remote: workspaceAgentSkillsCapability.remote,
      webviews: ["workspace"],
      permissions: [
        "allow-desktop-workspace-agent-offer",
        "allow-desktop-workspace-answer-agent-offer",
      ],
    })
    // Any active workspace page may open its own links; Rust checks it is the
    // active connection's origin and allows only web, mail and phone links.
    expect(workspaceOpenExternalCapability).toMatchObject({
      identifier: "workspace-open-external",
      local: false,
      remote: workspaceChromeCapability.remote,
      webviews: ["workspace"],
      permissions: ["allow-desktop-workspace-open-external"],
    })
    expect(trustedShellCapability.permissions).not.toContain(
      "allow-desktop-workspace-open-external"
    )
    // Remote workspace pages and the shell never get the workspace commands.
    for (const permission of [
      ...workspaceUpdatesCapability.permissions,
      ...workspaceAgentOfferCapability.permissions,
    ]) {
      expect(trustedShellCapability.permissions).not.toContain(permission)
      expect(workspaceChromeCapability.permissions).not.toContain(permission)
    }
    expect(trustedShellCapability.permissions).not.toContain(
      "allow-desktop-agent-skills-status"
    )
    expect(workspaceChromeCapability.permissions).not.toContain(
      "allow-desktop-agent-skills-status"
    )
  })

  test("requires signed updates from the stable immutable release surface", () => {
    expect(config.plugins.updater.endpoints).toEqual([
      "https://worktable.dev/releases/latest/desktop-updater.json",
    ])
    expect(config.plugins.updater.pubkey.trim()).not.toBe("")
    expect(config.plugins.updater.pubkey).not.toContain("REQUIRED")
  })

  test("packaging requires a separately supplied General Sans font", () => {
    const root = mkdtempSync(join(tmpdir(), "worktable-desktop-fonts-"))
    try {
      for (const name of [
        "fraunces-variable-latin.woff2",
        "jetbrains-mono-variable-latin.woff2",
      ]) {
        copyFileSync(join(appRoot, "ui/fonts", name), join(root, name))
      }
      expect(() => verifyDesktopFonts(root)).toThrow(
        "Missing Desktop font general-sans-variable.woff2"
      )
      const generalSans = join(root, "general-sans-variable.woff2")
      writeFileSync(generalSans, "")
      expect(() => verifyDesktopFonts(root)).toThrow("Invalid Desktop WOFF2")
      // A real open-licensed WOFF2 exercises the packaging format contract
      // without requiring the proprietary font in the public test checkout.
      copyFileSync(join(root, "fraunces-variable-latin.woff2"), generalSans)
      expect(() => verifyDesktopFonts(root)).not.toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

const generatedRoot = join(nativeRoot, "generated")
const runtimeRoot = join(generatedRoot, "runtime", "worktable")
const describePreparedRuntime =
  process.platform === "darwin" &&
  existsSync(join(runtimeRoot, "manifest.json"))
    ? describe
    : describe.skip

describePreparedRuntime("prepared packaged runtime", () => {
})

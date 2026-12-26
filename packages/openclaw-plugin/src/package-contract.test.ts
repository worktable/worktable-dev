import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const manifest = JSON.parse(
  readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8")
) as {
  description: string
  version: string
  icon?: string
  activation?: { onCommands?: string[] }
  commandAliases?: Array<{ name?: string; kind?: string }>
}

const packageJson = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as {
  version: string
  description: string
  license?: string
  files?: string[]
  peerDependencies?: { openclaw?: string }
  devDependencies?: { openclaw?: string }
  repository?: { type?: string; url?: string; directory?: string }
  openclaw?: {
    channel?: { blurb?: string }
    compat?: { pluginApi?: string; minGatewayVersion?: string }
    build?: { openclawVersion?: string; pluginSdkVersion?: string }
    install?: {
      clawhubSpec?: string
      defaultChoice?: string
      minHostVersion?: string
    }
  }
}

describe("packed OpenClaw contract", () => {
  test("declares the command ownership needed for lazy plugin CLI loading", () => {
    expect(manifest.activation?.onCommands).toContain("worktable")
    expect(manifest.commandAliases).toContainEqual({
      name: "worktable",
      kind: "cli",
    })
  })

  test("keeps package, manifest, and OpenClaw compatibility aligned", () => {
    expect(manifest.version).toBe(packageJson.version)
    const verifiedVersion = packageJson.devDependencies?.openclaw
    expect(verifiedVersion).toMatch(/^\d+\.\d+\.\d+(?:-\d+)?$/)
    expect(packageJson.peerDependencies?.openclaw).toBe(`>=${verifiedVersion}`)
    expect(packageJson.openclaw?.compat).toEqual({
      pluginApi: `>=${verifiedVersion}`,
      minGatewayVersion: verifiedVersion,
    })
    expect(packageJson.openclaw?.build).toEqual({
      openclawVersion: verifiedVersion,
      pluginSdkVersion: verifiedVersion,
    })
    expect(packageJson.openclaw?.install).toEqual({
      clawhubSpec: "clawhub:@worktable/openclaw",
      defaultChoice: "clawhub",
      minHostVersion: `>=${verifiedVersion}`,
    })
  })
})

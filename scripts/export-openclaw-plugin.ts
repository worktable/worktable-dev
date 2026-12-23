#!/usr/bin/env bun

import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isOpenClawSkillFile } from "../packages/openclaw-plugin/scripts/skill-package.ts"
import { skillsFor, WORKTABLE_SKILLS } from "./skill-inventory.ts"

const repositoryRoot = resolve(import.meta.dir, "..")
const pluginSource = join(repositoryRoot, "packages/openclaw-plugin")

export const OPENCLAW_PUBLIC_FILES = [
  ".gitignore",
  "CHANGELOG.md",
  "LICENSE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "bun.lock",
  "index.ts",
  "openclaw.plugin.json",
  "package.json",
  "router.ts",
  "scripts/build.ts",
  "scripts/pack-dogfood.ts",
  "scripts/skill-package.ts",
  "scripts/verify-packed-artifact.ts",
  "scripts/verify-packed-discovery.ts",
  "scripts/verify-third-party-notices.ts",
  "setup-entry.ts",
  "src/access.test.ts",
  "src/access.ts",
  "src/accounts.ts",
  "src/channel.test.ts",
  "src/channel.ts",
  "src/codex-home.ts",
  "src/connector.test.ts",
  "src/connector.ts",
  "src/delivery-identity.ts",
  "src/fake-worktable-client.ts",
  "src/json-store.ts",
  "src/library.test.ts",
  "src/library.ts",
  "src/openclaw-dispatcher.test.ts",
  "src/openclaw-dispatcher.ts",
  "src/own-connection.test.ts",
  "src/own-connection.ts",
  "src/package-contract.test.ts",
  "src/pairing.test.ts",
  "src/pairing.ts",
  "src/read-only-tools.ts",
  "src/reply-outbox.ts",
  "src/router-core.ts",
  "src/router-host.ts",
  "src/router-server.test.ts",
  "src/router-server.ts",
  "src/runtime.ts",
  "src/thread-topic.ts",
  "src/tool-entry.test.ts",
  "src/tool-entry.ts",
  "src/types.ts",
  "src/worktable-client.test.ts",
  "src/worktable-client.ts",
  "src/worktable-contract.test.ts",
  "src/worktable-contract.ts",
  "tsconfig.json",
] as const

/**
 * @worktable/mcp-router, which the plugin bundles, travels with the public
 * source under vendor/mcp-router so it builds on its own.
 */
const ROUTER_SOURCES = [
  "LICENSE",
  "src/cursor.ts",
  "src/directory.ts",
  "src/errors.ts",
  "src/ids.ts",
  "src/index.ts",
  "src/merge.ts",
  "src/panel.ts",
  "src/pending-tasks.ts",
  "src/route.ts",
  "src/router.ts",
  "src/tool.ts",
].map((file) => ({
  path: `vendor/mcp-router/${file.replace(/^src\//, "")}`,
  source: `packages/mcp-router/${file}`,
}))

export const OPENCLAW_VENDOR_FILES = ROUTER_SOURCES.map(({ path }) => path)

/** The one plugin file that names the router's place, and where it points in the export. */
const ROUTER_CORE = {
  path: "src/router-core.ts",
  from: '"../../mcp-router/src/index.ts"',
  to: '"../vendor/mcp-router/index.ts"',
}

const OPENCLAW_SKILL_SOURCES = skillsFor("openclaw", WORKTABLE_SKILLS).flatMap(
  (skill) =>
    skill.files.filter(isOpenClawSkillFile).map((file) => ({
      path: `skills/${skill.name}/${file}`,
      source: `${skill.sourceDirectory}/${file}`,
    }))
)

export const OPENCLAW_SKILL_FILES = OPENCLAW_SKILL_SOURCES.map(
  ({ path }) => path
)

interface ExportOptions {
  outputDirectory: string
  sourceDirectory?: string
  /** Repository root that the skill inventory paths resolve against. */
  skillRepositoryRoot?: string
}

interface SourceManifest {
  schemaVersion: 2
  sourcePath: "packages/openclaw-plugin"
  files: Record<string, string>
}

function sha256(contents: Uint8Array): string {
  return createHash("sha256").update(contents).digest("hex")
}

function assertSafeOutputDirectory(outputDirectory: string): string {
  const resolved = resolve(outputDirectory)
  if (
    basename(resolved) !== "openclaw" ||
    basename(dirname(resolved)) !== "plugins"
  ) {
    throw new Error(
      `Refusing to replace unsafe output path ${resolved}; expected .../plugins/openclaw`
    )
  }
  if (resolved === pluginSource || resolved.startsWith(`${pluginSource}/`)) {
    throw new Error("Refusing to export over the private plugin source")
  }
  return resolved
}

export async function exportOpenClawPlugin(
  options: ExportOptions
): Promise<SourceManifest> {
  const sourceDirectory = resolve(options.sourceDirectory ?? pluginSource)
  const skillRepositoryRoot = resolve(
    options.skillRepositoryRoot ?? repositoryRoot
  )
  const outputDirectory = assertSafeOutputDirectory(options.outputDirectory)
  const files: Record<string, string> = {}
  const rendered = new Map<string, Uint8Array>()

  for (const path of OPENCLAW_PUBLIC_FILES) {
    const sourcePath = join(sourceDirectory, path)
    const metadata = await lstat(sourcePath)
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Public plugin source must be a regular file: ${path}`)
    }
    let contents: Uint8Array = await readFile(sourcePath)
    if (path === ROUTER_CORE.path) {
      const text = new TextDecoder().decode(contents)
      if (!text.includes(ROUTER_CORE.from))
        throw new Error(`${path} no longer imports ${ROUTER_CORE.from}; update the exporter`)
      contents = new TextEncoder().encode(text.replace(ROUTER_CORE.from, ROUTER_CORE.to))
    }
    rendered.set(path, contents)
    files[path] = sha256(contents)
  }
  for (const { path, source } of ROUTER_SOURCES) {
    const sourcePath = join(skillRepositoryRoot, source)
    const metadata = await lstat(sourcePath)
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Router source must be a regular file: ${path}`)
    }
    const contents = await readFile(sourcePath)
    rendered.set(path, contents)
    files[path] = sha256(contents)
  }
  for (const { path, source } of OPENCLAW_SKILL_SOURCES) {
    const sourcePath = join(skillRepositoryRoot, source)
    const metadata = await lstat(sourcePath)
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Canonical skill source must be a regular file: ${path}`)
    }
    const contents = await readFile(sourcePath)
    rendered.set(path, contents)
    files[path] = sha256(contents)
  }

  const manifest: SourceManifest = {
    // Public receipts identify exported bytes, never private Git ancestry.
    schemaVersion: 2,
    sourcePath: "packages/openclaw-plugin",
    files,
  }

  await rm(outputDirectory, { recursive: true, force: true })
  await mkdir(outputDirectory, { recursive: true })
  for (const [path, contents] of rendered) {
    const destination = join(outputDirectory, path)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, contents)
  }
  await writeFile(
    join(outputDirectory, "SOURCE.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  )
  return manifest
}

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim()
}

async function main(): Promise<void> {
  const outputFlag = process.argv.indexOf("--output")
  const output = outputFlag >= 0 ? process.argv[outputFlag + 1] : undefined
  if (!output) {
    throw new Error(
      "Usage: bun scripts/export-openclaw-plugin.ts --output /path/to/worktable-dev/plugins/openclaw"
    )
  }

  const dirty = git([
    "status",
    "--porcelain",
    "--",
    "packages/openclaw-plugin",
    "packages/mcp-router",
    "plugins/worktable/skill-inventory.json",
    "plugins/worktable/skills",
    "skills",
    "scripts/skill-inventory.ts",
    relative(repositoryRoot, fileURLToPath(import.meta.url)),
  ])
  if (dirty) {
    throw new Error(
      "Commit the plugin and exporter before generating public source:\n" +
        dirty
    )
  }

  const sourceCommit = git(["rev-parse", "HEAD"])
  const manifest = await exportOpenClawPlugin({
    outputDirectory: output,
  })
  console.log(
    `Exported ${Object.keys(manifest.files).length} files from ${sourceCommit}`
  )
}

if (import.meta.main) {
  await main()
}

import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  cp,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  aggregatePublicFiles,
  exportWorktablePlugin,
  WORKTABLE_PLUGIN_PUBLIC_CATALOGS,
  WORKTABLE_PLUGIN_PUBLIC_FILES,
} from "./export-worktable-plugin"

const temporaryDirectories: string[] = []
const REAL_IO_TIMEOUT_MS = 15_000
const pluginSource = resolve(import.meta.dir, "..", "plugins/worktable")

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true }))
  )
})

async function relativeFiles(root: string, prefix = ""): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(join(root, prefix), {
    withFileTypes: true,
  })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...(await relativeFiles(root, path)))
    else if (entry.isFile()) files.push(path)
  }
  return files.sort()
}

async function temporaryDirectory(prefix: string): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  temporaryDirectories.push(path)
  return path
}

describe("Worktable plugin public exporter", () => {
  test(
    "exports only the allowlist with reproducible file hashes",
    async () => {
      const temporary = await temporaryDirectory("worktable-plugin-export-")
      const output = join(temporary, "plugins/worktable")
      const receipt = await exportWorktablePlugin({ outputDirectory: output })
      const expectedFiles = [
        ...WORKTABLE_PLUGIN_PUBLIC_FILES.map(
          (path) => `plugins/worktable/${path}`
        ),
        ...Object.keys(WORKTABLE_PLUGIN_PUBLIC_CATALOGS),
      ]

      expect(Object.keys(receipt.files)).toEqual(expectedFiles)
      expect(await relativeFiles(temporary)).toEqual(expectedFiles.sort())
      for (const [path, expected] of Object.entries(receipt.files)) {
        const contents = await readFile(join(temporary, path))
        expect(createHash("sha256").update(contents).digest("hex")).toBe(
          expected
        )
      }
      expect(receipt.aggregateSha256).toBe(aggregatePublicFiles(receipt.files))
      expect(receipt).toEqual(
        expect.objectContaining({
          name: "worktable",
          version: JSON.parse(
            await readFile(join(pluginSource, "plugin.json"), "utf8")
          ).version,
        })
      )
    },
    REAL_IO_TIMEOUT_MS
  )

  test(
    "refuses private or credential-shaped content",
    async () => {
      const temporary = await temporaryDirectory("worktable-plugin-secret-")
      const source = join(temporary, "source")
      await cp(pluginSource, source, { recursive: true })
      await writeFile(
        join(source, "README.md"),
        "Authorization: Bearer secret-example-value\n",
        "utf8"
      )

      await expect(
        exportWorktablePlugin({
          sourceDirectory: source,
          outputDirectory: join(temporary, "plugins/worktable"),
        })
      ).rejects.toThrow("bearer credential")

      await writeFile(
        join(source, "README.md"),
        "ANTHROPIC_API_KEY=sk-ant-api03-examplecredentialvalue\n",
        "utf8"
      )
      await expect(
        exportWorktablePlugin({
          sourceDirectory: source,
          outputDirectory: join(temporary, "plugins/worktable"),
        })
      ).rejects.toThrow("credential-shaped token")

      const policyPath = join(temporary, "publication-policy.json")
      await writeFile(
        policyPath,
        JSON.stringify({
          schemaVersion: 1,
          forbiddenLiterals: ["private.example.test"],
        })
      )
      await writeFile(
        join(source, "README.md"),
        "https://PRIVATE.example.test/internal"
      )
      const options = {
        sourceDirectory: source,
        outputDirectory: join(temporary, "plugins/worktable"),
        publicationPolicyPath: policyPath,
      }
      await expect(exportWorktablePlugin(options)).rejects.toThrow(
        "private publication policy"
      )
      await writeFile(policyPath, "{broken")
      await expect(exportWorktablePlugin(options)).rejects.toThrow(
        "Invalid private publication policy"
      )
      await rm(policyPath)
      await expect(exportWorktablePlugin(options)).rejects.toThrow()
    },
    REAL_IO_TIMEOUT_MS
  )

  test("refuses to replace a path outside plugins/worktable", async () => {
    const temporary = await temporaryDirectory("worktable-export-test-")
    await expect(
      exportWorktablePlugin({
        outputDirectory: resolve(temporary, "worktable"),
      })
    ).rejects.toThrow("unsafe output path")
  })
})

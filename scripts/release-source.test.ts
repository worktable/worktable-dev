import { expect, test } from "bun:test"
import fc from "fast-check"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveSourceMetadata } from "./release-source.ts"

function withPublicSource(
  run: (fixture: {
    root: string
    git: (...args: string[]) => string
    packageFile: string
    repository: string
    writePackage: (license: string) => void
    commit: string
    env: Record<string, string>
    publicMetadata: ReturnType<typeof resolveSourceMetadata>
  }) => void
): void {
  const root = mkdtempSync(join(tmpdir(), "worktable-source-identity-"))
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(
      ["git", "-c", "core.hooksPath=/dev/null", ...args],
      { cwd: root }
    )
    if (!result.success) throw new Error(result.stderr.toString())
    return result.stdout.toString().trim()
  }
  const packageFile = join(root, "package.json")
  const repository = "https://github.com/example/public-source"
  const writePackage = (license: string) =>
    writeFileSync(packageFile, JSON.stringify({ license, version: "1.2.3" }))
  try {
    git("init", "--initial-branch=main")
    git("config", "user.name", "Source identity fixture")
    git("config", "user.email", "fixture@example.invalid")
    git("remote", "add", "origin", repository + ".git")
    writePackage("AGPL-3.0-only")
    writeFileSync(join(root, ".gitignore"), "nested/\n.env\n.env.*\n*.pem\n")
    git("add", "package.json", ".gitignore")
    git("commit", "-m", "Public source fixture")
    const commit = git("rev-parse", "HEAD")
    const env = {
      WORKTABLE_PUBLIC_SOURCE_REPOSITORY: repository,
      WORKTABLE_PUBLIC_SOURCE_COMMIT: commit,
      GITHUB_REPOSITORY: "private-owner/private-repository",
      GITHUB_SHA: "a".repeat(40),
      GITHUB_REF_NAME: "private-branch",
      GITHUB_RUN_ID: "1234",
      WORKTABLE_RELEASE_TAG: "private-tag",
    }
    const publicMetadata = resolveSourceMetadata(root, env)
    run({
      root,
      git,
      packageFile,
      repository,
      writePackage,
      commit,
      env,
      publicMetadata,
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test("public source identity recovers after each rejected repository state", () => {
  withPublicSource(
    ({
      root,
      git,
      packageFile,
      repository,
      writePackage,
      env,
      publicMetadata,
    }) => {
      // Each mutation breaks the same publication boundary; randomize their
      // order to prove a rejected state cannot contaminate the next valid build.
      const mutations = [
        "commit",
        "origin",
        "tracked",
        "untracked",
        "license",
        "missing",
        "nested",
      ] as const
      fc.assert(
        fc.property(
          fc.shuffledSubarray([...mutations], {
            minLength: mutations.length,
            maxLength: mutations.length,
          }),
          (order) => {
            for (const mutation of order) {
              const candidateEnv = { ...env }
              let candidateRoot = root
              if (mutation === "commit")
                candidateEnv.WORKTABLE_PUBLIC_SOURCE_COMMIT = "b".repeat(40)
              if (mutation === "origin")
                git(
                  "remote",
                  "set-url",
                  "origin",
                  "https://github.com/example/wrong-source"
                )
              if (mutation === "tracked")
                writeFileSync(
                  packageFile,
                  JSON.stringify({ license: "AGPL-3.0-only", name: "changed" })
                )
              if (mutation === "untracked")
                writeFileSync(join(root, "private.txt"), "fixture")
              if (mutation === "license") writePackage("UNLICENSED")
              if (mutation === "missing")
                candidateEnv.WORKTABLE_PUBLIC_SOURCE_COMMIT = ""
              if (mutation === "nested") {
                candidateRoot = join(root, "nested")
                mkdirSync(candidateRoot)
                writeFileSync(
                  join(candidateRoot, "package.json"),
                  JSON.stringify({ license: "AGPL-3.0-only" })
                )
              }
              expect(() =>
                resolveSourceMetadata(candidateRoot, candidateEnv)
              ).toThrow()
              if (mutation === "tracked" || mutation === "license")
                writePackage("AGPL-3.0-only")
              if (mutation === "origin")
                git("remote", "set-url", "origin", repository + ".git")
              if (mutation === "untracked") rmSync(join(root, "private.txt"))
              if (mutation === "nested")
                rmSync(join(root, "nested"), { recursive: true })
              expect(resolveSourceMetadata(root, env)).toEqual(publicMetadata)
            }
          }
        ),
        { numRuns: 3 }
      )
    }
  )
})

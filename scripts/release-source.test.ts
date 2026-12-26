import { expect, test } from "bun:test"
import fc from "fast-check"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  resolveSourceMetadata,
  verifyPublicSourceMetadata,
  verifyReleaseSourceMetadata,
} from "./release-source.ts"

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

test("release metadata must match independently captured public identity", () => {
  withPublicSource(
    ({ root, repository, commit, env, publicMetadata, writePackage }) => {
      for (const sourceRepo of [
        "https://user:secret@github.com/example/public-source",
        repository + "?secret=value",
        repository + "/../private",
        "https://example.invalid/repo",
      ]) {
        expect(() =>
          resolveSourceMetadata(root, {
            ...env,
            WORKTABLE_PUBLIC_SOURCE_REPOSITORY: sourceRepo,
          })
        ).toThrow()
      }
      expect(() =>
        verifyPublicSourceMetadata({
          ...publicMetadata,
          workflowRunUrl: "https://github.com/private/repo/actions/runs/1234",
        })
      ).toThrow()
      expect(() =>
        verifyPublicSourceMetadata({
          ...publicMetadata,
          sourceUrl: repository + "/tree/main",
        })
      ).toThrow()

      expect(() =>
        verifyReleaseSourceMetadata(publicMetadata, "public", publicMetadata)
      ).toThrow("independently captured")
      for (const stale of [
        {
          ...publicMetadata,
          sourceCommit: "b".repeat(40),
          sourceUrl: `${repository}/tree/${"b".repeat(40)}`,
        },
        {
          ...publicMetadata,
          sourceRepo: "https://github.com/example/other-public",
          sourceUrl: `https://github.com/example/other-public/tree/${commit}`,
        },
        { ...publicMetadata, sourceTag: "v1.2.3" },
        { ...publicMetadata, version: "9.9.9" },
      ]) {
        // A coherent manifest/index pair is insufficient: both must match the
        // independently captured checkout, including the explicit tag decision.
        expect(() =>
          verifyReleaseSourceMetadata(stale, "public", stale, publicMetadata)
        ).toThrow("captured checkout")
      }

      // Existing private rehearsals retain their runner provenance contract.
      writePackage("UNLICENSED")
      const privateMetadata = resolveSourceMetadata(root, {
        GITHUB_REPOSITORY: "private-owner/private-repository",
        GITHUB_RUN_ID: "1234",
        GITHUB_REF_NAME: "main",
      })
      expect(privateMetadata.sourceCommit).toBe(commit)
      expect(privateMetadata.workflowRunUrl).toBe(
        "https://github.com/private-owner/private-repository/actions/runs/1234"
      )
      expect(privateMetadata.sourceUrl).toBeUndefined()
      expect(() =>
        verifyReleaseSourceMetadata(
          privateMetadata,
          "public",
          publicMetadata,
          publicMetadata
        )
      ).toThrow()
      expect(() =>
        verifyReleaseSourceMetadata(
          publicMetadata,
          "public",
          privateMetadata,
          publicMetadata
        )
      ).toThrow()
      expect(() =>
        verifyReleaseSourceMetadata(
          {
            ...publicMetadata,
            sourceCommit: "b".repeat(40),
            sourceUrl: `${repository}/tree/${"b".repeat(40)}`,
          },
          "public",
          publicMetadata,
          publicMetadata
        )
      ).toThrow()
      expect(() =>
        verifyReleaseSourceMetadata(
          privateMetadata,
          "public",
          privateMetadata,
          publicMetadata
        )
      ).toThrow()
      fc.assert(
        fc.property(
          fc.subarray(["sourceVisibility", "sourceUrl"] as const, {
            minLength: 1,
          }),
          (removed) => {
            const stripped = { ...publicMetadata }
            for (const key of removed) delete stripped[key]
            expect(() =>
              verifyReleaseSourceMetadata(
                stripped,
                "public",
                stripped,
                publicMetadata
              )
            ).toThrow()
          }
        ),
        { numRuns: 6 }
      )
      expect(
        verifyReleaseSourceMetadata(privateMetadata, "private", privateMetadata)
      ).toBe("private")
      expect(() =>
        verifyReleaseSourceMetadata(publicMetadata, "private", publicMetadata)
      ).toThrow()
      expect(
        verifyReleaseSourceMetadata(
          publicMetadata,
          "public",
          publicMetadata,
          publicMetadata
        )
      ).toBe("public")
    }
  )
})

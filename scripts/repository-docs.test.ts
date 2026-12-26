import { expect, test } from "bun:test"
import { repositoryDocsOnly } from "./repository-docs.ts"

test("only reviewed repository prose and intake paths bypass product verification", () => {
  expect(
    repositoryDocsOnly([
      "README.md",
      "CONTRIBUTING.md",
      ".github/CODEOWNERS",
      ".github/ISSUE_TEMPLATE/bug.yml",
      "docs/images/example.png",
    ])
  ).toBe(true)
  for (const path of [
    "apps/docs/src/content/docs/start.md",
    "docs/open-source/files.json",
    "package.json",
    ".github/workflows/ci.yml",
    "scripts/repository-docs.ts",
    "docs/images/example.ts",
    "docs/unknown.md",
    "packages/server/src/removed.ts",
    "README.md/child.ts",
  ]) {
    expect(repositoryDocsOnly(["README.md", path])).toBe(false)
  }
  expect(repositoryDocsOnly([])).toBe(false)
})

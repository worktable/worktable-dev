import { describe, expect, test } from "bun:test"
import { publicTestSuites, webBrowserSuiteIds } from "./public-suites.ts"
import {
  productDocsOnly,
  publicChangePaths,
  selectPublicSuiteIds,
} from "./public-selection.ts"

const required = publicTestSuites
  .filter((s) => s.profiles.includes("required"))
  .map((s) => s.id)
const all = publicTestSuites.map((s) => s.id)

describe("public evidence ownership", () => {
  test("independent surfaces retain required evidence and their actual expensive owners", () => {
    for (const [path, extra] of [
      ["apps/cli/src/config.ts", []],
      ["packages/openclaw-plugin/src/connector.ts", []],
      ["packages/hermes-plugin/worktable_hermes/connector.py", []],
      ["apps/web/src/routes/index.tsx", webBrowserSuiteIds],
      ["apps/desktop/ui/main.ts", ["desktop-contracts", "desktop-browser"]],
      [
        "packages/ui/src/button.tsx",
        [...webBrowserSuiteIds, "desktop-browser"],
      ],
    ] as const)
      expect(new Set(selectPublicSuiteIds([path]))).toEqual(
        new Set([...required, ...extra])
      )
    expect(
      selectPublicSuiteIds(["apps/web/a.ts", "apps/desktop/b.ts"])
    ).toEqual(all)
  })

  test("every web browser file, including a new nested one, has exactly one shard", () => {
    const web = publicTestSuites.filter((s) =>
      webBrowserSuiteIds.includes(s.id)
    )
    for (const path of [
      "apps/web/e2e/agents.browser.ts",
      "apps/web/e2e/organize.browser.ts",
      "apps/web/e2e/nested/new-journey.browser.ts",
    ])
      expect(web.filter((s) => s.owns(path)).length).toBe(1)
    expect(
      web.find((s) => s.owns("apps/web/e2e/nested/new-journey.browser.ts"))?.id
    ).toBe(webBrowserSuiteIds.at(-1))
  })

  test("unknown and shared inputs fail closed, including either side of a rename", () => {
    for (const paths of [
      [],
      ["bun.lock"],
      ["packages/server/src/index.ts"],
      ["packages/types/src/index.ts"],
      ["scripts/testing/run.ts"],
      ["new-surface/a.ts"],
      ["apps/cli/a.ts", "packages/new/a.ts"],
    ]) {
      expect(selectPublicSuiteIds(paths)).toEqual(all)
    }
    expect(publicChangePaths("missing", "missing")).toEqual([])
    expect(
      productDocsOnly(["apps/docs/src/content/docs/start.md", "README.md"])
    ).toBe(true)
    expect(
      selectPublicSuiteIds(["apps/docs/src/content/docs/start.md"])
    ).toEqual(required)
    for (const input of [
      "mcp-tools.json",
      "scripts/generate-docs-content.ts",
      "apps/cli/src/index.ts",
      "packages/server/src/widget-authoring.ts",
    ])
      expect(
        productDocsOnly(["apps/docs/src/content/docs/start.md", input])
      ).toBe(false)
  })
})

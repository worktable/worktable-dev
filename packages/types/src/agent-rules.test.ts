import { expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { AGENT_RULES_LINE } from "./agent-rules"

it("offers the same line setup writes as the web shows to copy", () => {
  const web = ["apps/web/src/lib/help/registry.ts", "apps/web/src/components/agent-instructions.tsx"]
  for (const file of web) {
    expect(readFileSync(join(import.meta.dir, "../../..", file), "utf8")).toContain(JSON.stringify(AGENT_RULES_LINE))
  }
})

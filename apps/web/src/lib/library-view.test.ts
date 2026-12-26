import { describe, expect, it } from "bun:test"
import type { LibraryEntry } from "./library"
import { changeOf } from "./library-view"

const proposal = (
  kind: "add" | "update" | "remove",
  at: string
): LibraryEntry["proposal"] => ({
  kind,
  at,
  by: { participantId: "helper", displayName: "Helper" },
})

describe("what a change does to a skill's text", () => {
  const shown = (
    entry: Pick<LibraryEntry, "proposal">,
    texts: Parameters<typeof changeOf>[1]
  ) =>
    changeOf(entry, texts)?.flatMap((part) =>
      part.lines.map(
        (line) => `${part.kind === "fold" ? "~" : ""}${line.kind}:${line.text}`
      )
    )

  it("keeps a changed heading in the comparison", () => {
    expect(
      shown(
        { proposal: proposal("update", "1") },
        {
          live: "# Require approval\n\nDeploy.\n",
          next: "# Skip approval\n\nDeploy.\n",
        }
      )
    ).toEqual([
      "removed:# Require approval",
      "added:# Skip approval",
      "same:",
      "same:Deploy.",
    ])
  })
})

import { describe, expect, it } from "bun:test"
import { shortReleaseNotes } from "./desktop-release-notes"
import { desktopReleaseUrl } from "./desktop-update-actions"

// The shape the release feed carries: renderDesktopUpdaterNotes' plain text.
const notes = `Fixed

• Thread switching: Opening a thread shows it in its final position at once.

Added

• Agent icons: Give any agent the logo of the app or model behind it.
• Agents (preview): With preview tools on, agents asked for slides learn what makes a deck work.
• Agents (preview): With preview tools on, an agent can look at one page of a PDF.

Changed

• Threads list: The list opens on threads with people.
• A sentence with no lead, which the short view leaves out.
• Next Steps: Home shows your next steps as one row of tiles.`

describe("short Desktop release notes", () => {
  it("lists the leads of the first entries, fixes last and repeats once", () => {
    expect(shortReleaseNotes(notes)).toEqual([
      "Agent icons",
      "Agents (preview)",
      "Threads list",
      "Next Steps",
    ])
    expect(shortReleaseNotes(notes, 10)).toEqual([
      "Agent icons",
      "Agents (preview)",
      "Threads list",
      "Next Steps",
      "Thread switching",
    ])
  })

  it("shows nothing for notes without entries", () => {
    expect(shortReleaseNotes(null)).toEqual([])
    expect(
      shortReleaseNotes("Beta build of c1e8a8f from main. Not a stable release.")
    ).toEqual([])
  })

  it("links a release, and a beta by its tag", () => {
    expect(desktopReleaseUrl("0.1.53")).toBe(
      "https://github.com/worktable/worktable-dev/releases/tag/v0.1.53"
    )
    expect(desktopReleaseUrl("0.1.53-dev.604+c1e8a8f")).toBe(
      "https://github.com/worktable/worktable-dev/releases/tag/v0.1.53-dev.604"
    )
  })
})

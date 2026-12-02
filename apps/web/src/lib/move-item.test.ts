import { describe, expect, it } from "bun:test"
import type { DocumentListItem } from "@worktable/types"
import { HttpError } from "./http"
import {
  destinationFolders,
  folderSegment,
  followMove,
  pathInFolder,
  takenNameError,
} from "./move-item"
import { spaceDocumentTrees } from "./space-document-tree"

const markdown = { id: "worktable.markdown", sourceVersion: 1 } as const

function document(path: string): DocumentListItem {
  return {
    kind: "document",
    path,
    format: markdown,
    title: path,
    health: "supported",
    folderOperations: { move: true, archive: true, delete: true },
  }
}

function tree(paths: string[]) {
  return spaceDocumentTrees({
    documents: paths.map(document),
    docs: [],
    sort: "alphabetical",
  }).active
}

describe("Move destinations", () => {
  it("offers every folder, a Doc that holds others included, but never the item or what's inside it", () => {
    const nodes = tree([
      "notes/today",
      "plans/q4",
      "plans/q4/budget",
      "plans/archive/old",
      "readme",
    ])
    const folders = (item: string) =>
      destinationFolders(nodes, item).map(
        ({ node, depth }) => `${depth}:${node.path}`
      )
    expect(folders("readme")).toEqual([
      "0:notes",
      "0:plans",
      "1:plans/archive",
      "1:plans/q4",
    ])
    // A folder can't move into itself or anything under it, whatever the case.
    expect(folders("Plans")).toEqual(["0:notes"])
    expect(folders("plans/q4")).toEqual(["0:notes", "0:plans", "1:plans/archive"])
  })

  it("keeps the item's name in its new folder and names a new folder as the server does", () => {
    expect(pathInFolder("plans/q4", "notes")).toBe("notes/q4")
    expect(pathInFolder("plans/q4", "")).toBe("q4")
    expect(folderSegment("  Team Notes! ")).toBe("team-notes")
    expect(folderSegment("???")).toBe("")
  })

  it("follows an open page at or below what moved, and leaves others alone", () => {
    expect(followMove("plans/q4", "plans/q4", "notes/q4")).toBe("notes/q4")
    expect(followMove("Plans/Q4/budget", "plans/q4", "notes/q4")).toBe(
      "notes/q4/budget"
    )
    expect(followMove("plans/q40", "plans/q4", "notes/q4")).toBeNull()
    // The moved part in another Unicode form: what's below keeps its own.
    expect(followMove("cafe\u0301/menu", "caf\u00e9", "notes/caf\u00e9")).toBe(
      "notes/caf\u00e9/menu"
    )
  })
})

describe("a taken name", () => {
  it("says when what holds the name is archived, since it's out of sight", () => {
    const taken = (message: string) =>
      takenNameError(new HttpError(409, null, message), "skills/desk", "doc")
    expect(taken("Target path already exists: skills/desk")).toBe(
      "A doc named desk already exists here."
    )
    expect(
      taken(
        "Target path already exists: skills/desk. An archived document has it; restore or delete that one first."
      )
    ).toBe("An archived doc named desk is already here.")
    expect(taken("Document not found")).toBeNull()
    // A folder's move can clash on a Doc inside it: that Doc is named.
    expect(
      takenNameError(
        new HttpError(
          409,
          null,
          "Target path already exists: plans/desk. An archived document has it; restore or delete that one first."
        ),
        "plans",
        "folder"
      )
    ).toBe("An archived doc named desk is already here.")
    expect(
      takenNameError(
        new HttpError(409, null, "Target path already exists: plans/desk"),
        "plans",
        "folder"
      )
    ).toBe("A doc named desk already exists here.")
  })
})

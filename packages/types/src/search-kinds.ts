/** The kinds a search can be narrowed to. */
export const SEARCH_KINDS = [
  "doc",
  "html",
  "drawing",
  "file",
  "record",
  "thread",
] as const
export type SearchKind = (typeof SEARCH_KINDS)[number]

/** Which kind a search result is, from its type and format. */
export function searchResultKind(result: {
  type: "doc" | "record" | "thread"
  format?: { id: string }
}): SearchKind {
  if (result.type === "record") return "record"
  if (result.type === "thread") return "thread"
  switch (result.format?.id) {
    case "worktable.html":
      return "html"
    case "worktable.file":
      return "file"
    case "worktable.quickdraw":
    case "worktable.excalidraw":
      return "drawing"
    default:
      return "doc"
  }
}

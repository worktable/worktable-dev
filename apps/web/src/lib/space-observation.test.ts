import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { QueryClient } from "@tanstack/react-query"
import {
  documentPageQueryOptions,
  documentPageValidatedLive,
} from "./documents-queries"
import {
  noteDocumentChange,
  noteSpaceChange,
  noteSpaceLive,
  resetSpaceObservations,
} from "./space-observation"

const realFetch = globalThis.fetch

beforeEach(() => {
  resetSpaceObservations()
  globalThis.fetch = (async () =>
    Response.json({
      page: { kind: "document", document: { path: "notes/plan" } },
    })) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe("document reads proven current by the Space's socket", () => {
  it("reuses a page check until a change to its document, or the Space, reaches the live socket", async () => {
    const queryClient = new QueryClient()
    const read = () =>
      queryClient.fetchQuery({
        ...documentPageQueryOptions("space-live", "notes/plan"),
        staleTime: 0,
      })
    const proven = () => documentPageValidatedLive("space-live", "notes/plan")

    // Read before the socket is caught up: nothing proves it later.
    await read()
    noteSpaceLive("space-live", true)
    expect(proven()).toBe(false)

    await read()
    expect(proven()).toBe(true)
    // Another document's change leaves this check alone.
    noteDocumentChange("space-live", "notes/other")
    expect(proven()).toBe(true)
    // This document's change retires it, however the path is spelled.
    noteDocumentChange("space-live", "Notes/Plan")
    expect(proven()).toBe(false)

    // A change without a path (an alias, a rename) concerns every document.
    await read()
    noteSpaceChange("space-live")
    expect(proven()).toBe(false)

    await read()
    noteSpaceLive("space-live", false)
    expect(proven()).toBe(false)
  })
})

import { afterEach, describe, expect, it } from "bun:test"
import { fileURLToPath } from "node:url"
import { parseInLane, type ParsingJob } from "./contents-lane.ts"

const testWorker = [
  process.execPath,
  fileURLToPath(new URL("./fixtures/contents-test-worker.ts", import.meta.url)),
]

const bytesOf = (text: string): ParsingJob["bytes"] => async (write) => {
  const encoded = new TextEncoder().encode(text)
  // Two writes, as a file read a chunk at a time arrives.
  await write(encoded.subarray(0, 3))
  await write(encoded.subarray(3))
}

const parse = (reader: string, extra: Partial<ParsingJob> = {}) =>
  parseInLane({ reader, priority: "waiting", bytes: bytesOf("hello lane"), command: testWorker, ...extra })

afterEach(() => {
  delete process.env["WORKTABLE_CONTENTS_ECHO"]
})

describe("the parsing lane", () => {
  it("gives a reader the file's bytes and nothing else, and returns what it read", async () => {
    expect(await parse("echo")).toEqual({
      kind: "ok",
      output: {
        parts: [{ label: "All", text: "hello lane" }],
        facts: { bytes: 10, environment: 0 },
        gaps: [],
      },
    })
    expect(await parse("encrypted")).toEqual({
      kind: "refused",
      reason: "encrypted",
      message: "This file is password protected.",
    })
    expect(await parse("missing")).toMatchObject({ kind: "refused", reason: "unsupported" })
    // A reader that hangs is stopped, and the lane goes on to the next file.
    expect(await parse("hang", { limits: { timeMs: 500 } })).toMatchObject({ kind: "failed", why: "time" })
    expect(await parse("echo")).toMatchObject({ kind: "ok" })
  })
})

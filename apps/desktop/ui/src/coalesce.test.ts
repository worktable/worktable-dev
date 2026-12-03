import { describe, expect, test } from "bun:test"
import { coalesce } from "./coalesce"

describe("coalesced status reads", () => {
  test("calls during a read collapse into one more read", async () => {
    let reads = 0
    let release = () => {}
    const refresh = coalesce(async () => {
      reads += 1
      if (reads === 1) await new Promise<void>((done) => (release = done))
    })
    const first = refresh()
    void refresh()
    void refresh()
    release()
    await first
    expect(reads).toBe(2)
  })

  test("a call right after the last read finishes is not lost", async () => {
    let reads = 0
    const refresh = coalesce(async () => {
      reads += 1
      // A change announced just after the loop's last check, before anything
      // awaiting the finished read resumes.
      if (reads === 1)
        queueMicrotask(() => queueMicrotask(() => void refresh()))
    })
    await refresh()
    await refresh()
    expect(reads).toBe(3)
  })
})

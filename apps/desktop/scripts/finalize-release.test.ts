import { expect, test } from "bun:test"
import { finalizeDesktopRelease } from "./finalize-release"

test("one failed distributable rejects finalization after the other branch settles", async () => {
  const updater = Promise.withResolvers<void>()
  let updaterSettled = false
  const finalizing = finalizeDesktopRelease(async (script) => {
    if (script === "finalize-release-dmg.ts")
      throw new Error("Apple rejected DMG")
    if (script === "verify-release-updater.ts") {
      await updater.promise
      updaterSettled = true
    }
  })
  updater.resolve()
  await expect(finalizing).rejects.toThrow(
    "Desktop release finalization failed"
  )
  expect(updaterSettled).toBe(true)
})

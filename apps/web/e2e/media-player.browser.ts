import { writeFile } from "node:fs/promises"
import { expect, test } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

// Twelve seconds of silent, mono, 8-bit PCM. Use the browser's actual
// media loader, including its range requests and asynchronous seek.
function recording() {
  const length = 12 * 8000
  const bytes = Buffer.alloc(44 + length, 128)
  bytes.write("RIFF", 0)
  bytes.writeUInt32LE(length + 36, 4)
  bytes.write("WAVEfmt ", 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(8000, 28)
  bytes.writeUInt16LE(1, 32)
  bytes.writeUInt16LE(8, 34)
  bytes.write("data", 36)
  bytes.writeUInt32LE(length, 40)
  return new Uint8Array(bytes)
}

let harness: WebHarness
test.beforeAll(async () => {
  harness = await startWebHarness("media", {
    storageVersion: 2,
    mediaPlayback: true,
  })
  const spaces = harness.apiUrl + "/api/spaces"
  const created = await fetch(spaces, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "cuts", name: "Cuts" }),
  })
  expect(created.ok).toBe(true)
  const saved = await fetch(spaces + "/cuts/documents/file?path=take.wav", {
    method: "PUT",
    body: recording(),
  })
  expect(saved.ok).toBe(true)
  await writeFile(
    harness.workspacePath("spaces/cuts/docs/listen.md"),
    "# Listen\n\n" +
      Array.from(
        { length: 10 },
        (_, i) => "![Take " + i + "](./take.wav)"
      ).join("\n\n")
  )
})
test.afterAll(async () => {
  await harness?.stop()
})

test("existing rich Doc players still work when the pilot is off", async ({
  page,
}) => {
  const saved = await fetch(harness.apiUrl + "/api/spaces/cuts/docs/legacy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Legacy", styles: {} }],
        },
        {
          type: "audio",
          props: { name: "Take", url: "./take.wav", showPreview: true },
        },
      ],
    }),
  })
  expect(saved.ok).toBe(true)
  await page.route("**/api/system/deployment", async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    data.capabilities.mediaPlayer = false
    await route.fulfill({ response, json: data })
  })
  await page.goto(harness.webUrl + "/spaces/cuts/documents/legacy")
  const audio = page.locator("audio[controls]")
  await expect(audio).toBeVisible({ timeout: 45000 })
  await expect(audio).toHaveAttribute("src", /documents\/file[?]/)
  await audio.evaluate((el) => (el as HTMLAudioElement).play())
  await expect(audio).toHaveJSProperty("paused", false)
  await page.goto(harness.webUrl + "/spaces/cuts/documents/take.wav")
  await expect(page.getByText(/No preview for this file type/)).toBeVisible({
    timeout: 45000,
  })
  await expect(
    page.getByRole("button", { name: "Download" }).first()
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Play take.wav" })).toHaveCount(
    0
  )
})

test("embeds wait for Play and hand off the only active recording", async ({
  page,
}) => {
  const reads: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("/documents/file")) reads.push(request.url())
  })
  await page.goto(harness.webUrl + "/spaces/cuts/documents/listen")
  const play = page.getByRole("button", { name: "Play take.wav" })
  await expect(play).toHaveCount(10, { timeout: 45000 })
  expect(reads).toEqual([])
  await play.first().click()
  await expect(
    page.getByRole("button", { name: "Pause take.wav" })
  ).toBeVisible({ timeout: 30000 })
  const audio = page.locator("audio")
  await page.getByRole("button", { name: /open comments/ }).click()
  await expect(
    page.getByRole("button", { name: "Close comments" })
  ).toBeVisible()
  await expect(audio.first()).toHaveJSProperty("paused", false)
  await play.first().click()
  await expect(audio.nth(1)).toHaveJSProperty("paused", false)
  await expect(audio.first()).not.toHaveAttribute("src", /.+/)
})

test("a private time link opens paused on the original recording even after replacement", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const url = harness.webUrl + "/spaces/cuts/documents/take.wav"
  await page.goto(url)
  const play = page.getByRole("button", { name: "Play take.wav" })
  await expect(play).toBeVisible({ timeout: 45000 })
  await play.click()
  await page.getByRole("button", { name: "Pause take.wav" }).click()
  await page.getByRole("slider", { name: "Seek in take.wav" }).press("End")
  await page.getByRole("button", { name: "Back 10 seconds" }).click()
  await expect(
    page.getByRole("button", { name: "Comment at 0:02" })
  ).toBeVisible()
  await page.getByRole("button", { name: "Copy link at this time" }).click()
  await expect(page.getByText("Link copied")).toBeVisible()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toMatch(
    new RegExp("/spaces/cuts/documents/take[.]wav[?]media=1&")
  )
  const current = await page.locator("audio").getAttribute("src")
  const pin = new URL(current!).searchParams.get("pin")
  const changed = await fetch(
    harness.apiUrl + "/api/spaces/cuts/documents/file?path=take.wav",
    {
      method: "PUT",
      headers: { "If-Match": '"' + pin + '"' },
      body: "Different cut",
    }
  )
  expect(changed.ok).toBe(true)
  // MediaRecorder can omit the duration. Keep the browser's real byte
  // ranges and seek events but give the player that metadata condition.
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, "duration", {
      get: () => Infinity,
    })
  })
  await page.goto(link)
  await expect(page.getByText("Earlier version", { exact: false })).toBeVisible(
    { timeout: 45000 }
  )
  const audio = page.locator("audio")
  await expect(audio).toHaveJSProperty("currentTime", 2)
  await expect(audio).toHaveJSProperty("paused", true)
  await page.getByRole("button", { name: "Open latest" }).click()
  await expect(page).toHaveURL(url)
  await expect(audio).not.toHaveAttribute("src", /.+/)
  await page.getByRole("button", { name: "Play take.wav" }).click()
  await expect(page.getByText(/couldn’t play/)).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Download" }).first()
  ).toBeVisible()
})

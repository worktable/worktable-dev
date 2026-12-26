import { mkdir, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness

test.beforeAll(async () => {
  harness = await startWebHarness("annotations")
  const response = await fetch(`${harness.apiUrl}/api/spaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Annotations" }),
  })
  expect(response.ok).toBe(true)
})

test.afterAll(async () => {
  await harness?.stop()
})

/** The text a named ::highlight() marks on the page. */
const highlighted = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      [...(CSS.highlights.get(name) ?? [])].map((range) =>
        (range as Range).toString()
      ),
    name
  )
const draftHighlight = (page: Page) =>
  highlighted(page, "worktable-comment-draft")

/** The comment sheet slides in on mobile; a tap while it moves can miss. */
const settled = (composer: Locator) =>
  composer.evaluate((element) =>
    Promise.all(
      element
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().endTime !== Infinity
        )
        .map((animation) => animation.finished.catch(() => undefined))
    )
  )

test.describe("comments while reading", () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test("a Markdown Doc takes a comment on selected text without Edit, and keeps it on its passage through a rewrite", async ({
    page,
  }) => {
    test.setTimeout(120_000)
    const docPath = "reading"
    const file = harness.workspacePath(
      "spaces",
      "annotations",
      "docs",
      `${docPath}.md`
    )
    await mkdir(dirname(file), { recursive: true })
    await writeFile(
      file,
      "# Reading\n\nKeep this line.\n\nThe **launch date** moves to May.\n"
    )
    const annotationUrl = `${harness.apiUrl}/api/spaces/annotations/annotations?docPath=${docPath}`
    const savedAnnotations = async () =>
      (await (await page.request.get(annotationUrl)).json()).annotations

    await page.goto(
      `${harness.webUrl}/spaces/annotations/documents/${docPath}`,
      { waitUntil: "domcontentloaded" }
    )
    const article = page.locator("article.worktable-markdown")
    await expect(article).toContainText("moves to May.", { timeout: 60_000 })
    await expect(page.locator('[contenteditable="true"]')).toHaveCount(0)

    const header = page.locator("[data-worktable-app-header]")
    const edit = header.getByRole("button", { name: "Edit", exact: true })
    await expect(edit).toBeVisible()

    // From inside the bold words to the plain text after them.
    await article.locator("p", { hasText: "moves to May" }).evaluate((paragraph) => {
      const bold = paragraph.querySelector("strong")!
      const range = document.createRange()
      range.setStart(bold.firstChild!, 0)
      range.setEnd(bold.nextSibling!, " moves".length)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
    })
    const comment = page.getByRole("button", { name: "Comment", exact: true })
    await expect(
      header.getByRole("button", { name: "Comment", exact: true })
    ).toHaveCount(0)
    await comment.click()
    const composer = page.getByRole("dialog", { name: "Add Comment" })
    await expect(composer.getByRole("textbox")).toBeFocused()
    await settled(composer)
    await expect.poll(() => draftHighlight(page)).toEqual(["launch date moves"])
    await page.keyboard.insertText("Confirm with finance.")
    // A second press while the first is still sending makes no second
    // comment.
    let creates = 0
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.endsWith("/annotations")
      )
        creates += 1
    })
    await page.keyboard.press("Enter")
    await page.keyboard.press("Enter")
    await expect(composer).not.toBeVisible()

    await expect.poll(savedAnnotations).toMatchObject([
      {
        body: "Confirm with finance.",
        target: {
          type: "doc",
          docPath,
          quote: "launch date moves",
          prefix: expect.stringContaining("Keep this line."),
          suffix: " to May.",
        },
      },
    ])
    expect(creates).toBe(1)
    await expect
      .poll(() => highlighted(page, "worktable-comment"))
      .toEqual(["launch date moves"])

    // An agent rewrites the file around the passage.
    await writeFile(
      file,
      "# Reading\n\nA new opening.\n\n- The **launch date** moves to May, for now.\n"
    )
    await expect(article.locator("li")).toContainText("for now")
    await expect
      .poll(() => highlighted(page, "worktable-comment"))
      .toEqual(["launch date moves"])

    // An agent answers in Markdown, and the writer answers back.
    const [saved] = await savedAnnotations()
    const replied = await page.request.post(
      `${harness.apiUrl}/api/spaces/annotations/annotations/${saved.id}/replies`,
      {
        data: {
          body: "Moved to **June**.",
          author: { type: "agent", id: "agent-reviewer", name: "Reviewer" },
        },
      }
    )
    expect(replied.ok()).toBe(true)
    // The list shows the latest message; opening it shows the conversation.
    await page.getByRole("button", { name: /Moved to June\./ }).click()
    const thread = page.getByRole("article", { name: /^Comment by / })
    await expect(thread.locator("strong", { hasText: "June" })).toBeVisible()
    await page.getByPlaceholder(/^Reply/).click()
    await page.keyboard.insertText("Thanks, June works.")
    await page.keyboard.press("Enter")
    await expect
      .poll(async () =>
        (await savedAnnotations())[0].thread.map(
          (message: { body: string }) => message.body
        )
      )
      .toEqual(["Moved to **June**.", "Thanks, June works."])
    await expect(thread.getByText("Thanks, June works.")).toBeVisible()
    await page.getByRole("button", { name: "All Comments", exact: true }).click()
    await expect(
      page.getByRole("button", { name: /Thanks, June works\./ })
    ).toBeVisible()
  })
})

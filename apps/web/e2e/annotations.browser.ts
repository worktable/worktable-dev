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

for (const mobile of [true, false]) {
  test.describe(mobile ? "mobile" : "desktop", () => {
    test.use({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1280, height: 900 },
      hasTouch: mobile,
      isMobile: mobile,
    })

    test("annotations preserve the selected quote through composing and saving", async ({
      page,
    }) => {
      // Allow the cold dev-server editor bundle to load on shared CI workers.
      test.setTimeout(120_000)
      const docPath = mobile ? "mobile-selection" : "desktop-selection"
      const quote = "Review this sentence"
      const response = await page.request.put(
        `${harness.apiUrl}/api/spaces/annotations/docs/${docPath}`,
        {
          data: {
            content: [
              {
                id: "intro",
                type: "paragraph",
                content: "Context before the selection.",
              },
              {
                id: "selected-block",
                type: "paragraph",
                content: `${quote} before publishing.`,
              },
            ],
          },
        }
      )
      expect(response.ok()).toBe(true)
      const annotationUrl = `${harness.apiUrl}/api/spaces/annotations/annotations?docPath=${docPath}`
      const savedAnnotations = async () =>
        (await (await page.request.get(annotationUrl)).json()).annotations

      await page.goto(
        `${harness.webUrl}/spaces/annotations/documents/${docPath}`,
        { waitUntil: "domcontentloaded" }
      )
      const editor = page.locator('.bn-editor[contenteditable="true"]')
      const paragraph = editor.locator(
        '[data-id="selected-block"] .bn-inline-content'
      )
      await expect(paragraph).toHaveText(`${quote} before publishing.`, {
        timeout: 60_000,
      })
      const composer = page.getByRole("dialog", { name: "Add Comment" })
      // On a phone the sheet repeats the quote; beside the text, the page
      // keeps it marked instead.
      const expectQuote = async () => {
        if (mobile) await expect(composer.locator("blockquote")).toHaveText(quote)
        else await expect.poll(() => draftHighlight(page)).toEqual([quote])
      }
      const header = page.locator("[data-worktable-app-header]")
      const headerComment = header.getByRole("button", {
        name: "Comment",
        exact: true,
      })
      const toolbarComment = page
        .locator(".bn-mobile-formatting-toolbar")
        .getByRole("button", { name: "Comment", exact: true })
      const selectQuote = async (source: "toolbar" | "header" = "toolbar") => {
        // Native selection handles are OS UI, so focus the editor and select
        // the quote through it, then use a real touch tap on mobile to
        // exercise selection/focus preservation. Do not tap the text and set
        // a DOM range: ProseMirror copies its selection back to the page
        // 20 ms after gaining focus, and on a busy runner that can land after
        // the range and before the editor reads it, restoring the caret.
        await paragraph.evaluate((node, length) => {
          const { editor } = node.closest(".bn-editor") as HTMLElement & {
            editor: import("@tiptap/core").Editor
          }
          editor.view.focus()
          const from = editor.view.posAtDOM(node.firstChild!, 0)
          // Start from a caret, as a drag would, so selecting the same quote
          // again still reads as a new selection and shows the toolbar.
          editor.commands.setTextSelection(from)
          editor.commands.setTextSelection({ from, to: from + length })
        }, quote.length)
        await expect
          .poll(() => page.evaluate(() => window.getSelection()?.toString()))
          .toBe(quote)
        if (mobile) {
          // On touch screens, both the contextual header Comment button (full
          // text) and the mobile formatting toolbar Comment button stay available.
          await expect(headerComment).toBeVisible()
          await expect(headerComment).toHaveText("Comment")
          await expect(toolbarComment).toBeVisible()
          await (source === "header" ? headerComment : toolbarComment).tap()
        } else {
          await expect(headerComment).toHaveCount(0)
          await page
            .getByRole("button", { name: "Comment", exact: true })
            .click()
        }
        await expect(composer).toBeVisible()
        await settled(composer)
      }

      await selectQuote("header")
      await expectQuote()
      await expect(composer.getByRole("textbox")).toBeFocused()
      if (mobile) {
        await expect(composer.getByRole("heading", { name: "Add Comment" })).toBeVisible()
        await composer.getByRole("button", { name: "Close comment composer" }).tap()
      } else {
        await page.keyboard.press("Escape")
      }
      await expect(composer).not.toBeVisible()
      if (mobile) await expect(headerComment).toHaveCount(0)
      expect(await savedAnnotations()).toEqual([])

      await selectQuote("toolbar")
      await expectQuote()
      await expect(composer.getByRole("textbox")).toBeFocused()
      if (mobile) await page.keyboard.insertText("Please clarify the wording.")
      else await composer.getByRole("textbox").fill("Please clarify the wording.")
      await composer
        .getByRole("button", { name: "Send comment", exact: true })
        .click()
      await expect.poll(savedAnnotations).toMatchObject([
        {
          category: "comment",
          body: "Please clarify the wording.",
          // With the text around it, so the same words elsewhere are
          // never taken for it.
          target: {
            type: "block",
            blockId: "selected-block",
            quote,
            prefix: expect.stringContaining("before the selection."),
            suffix: expect.stringMatching(/^ before publishing\./),
          },
        },
      ])
      await expect(composer).not.toBeVisible()
      if (mobile) await expect(headerComment).toHaveCount(0)
      // On a phone the next comment is a tap away; the panel stays shut.
      await expect(
        page
          .getByRole("complementary")
          .filter({ has: page.getByRole("heading", { name: "Comments", exact: true }) })
          .getByText("Please clarify the wording.", { exact: true })
      ).toBeVisible({ visible: !mobile })
      await expect(paragraph).toHaveText(`${quote} before publishing.`)
      expect(await savedAnnotations()).toHaveLength(1)

      // A second annotation on the same block starts from a blank draft.
      await selectQuote("header")
      await expect(composer.getByRole("textbox")).toHaveValue("")
    })

    test("a reader without edit access reads a whole rich Doc, opens its links and pictures, and comments on it", async ({
      page,
    }) => {
      test.setTimeout(120_000)
      const docPath = mobile ? "mobile-read-only" : "desktop-read-only"
      const picture = await fetch(`${harness.webUrl}/apple-touch-icon-180x180.png`)
      const saved = await fetch(
        `${harness.apiUrl}/api/spaces/annotations/documents/file?path=${docPath}/mark.png`,
        { method: "PUT", body: new Uint8Array(await picture.arrayBuffer()) }
      )
      expect(saved.ok).toBe(true)
      const text = (value: string) => [{ type: "text", text: value, styles: {} }]
      // Longer than the saved preview shows, with what the preview can't do.
      const content: unknown[] = [
        { type: "heading", props: { level: 1 }, content: text("Read only") },
        {
          type: "paragraph",
          content: [
            ...text("Start with "),
            { type: "link", href: "https://example.com/guide", content: text("the guide") },
            ...text("."),
          ],
        },
        { type: "mermaid", props: { data: "graph LR\n  Draft --> Shipped", title: "Flow" } },
        { type: "image", props: { url: `${docPath}/mark.png`, name: "mark.png" } },
        { type: "paragraph", content: text("The launch date moves to May.") },
        ...Array.from({ length: 100 }, (_, index) => ({
          type: "paragraph",
          content: text(`Filler paragraph ${index + 1}.`),
        })),
        { type: "paragraph", content: text("Closing paragraph.") },
      ]
      const created = await fetch(`${harness.apiUrl}/api/spaces/annotations/docs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: docPath, title: "Read only", content }),
      })
      expect(created.ok).toBe(true)
      const { path } = (await created.json()) as { path: string }
      await page.route(
        new RegExp(`/api/spaces/annotations/documents/page\\?.*${path}`),
        async (route) => {
          const response = await route.fetch()
          const json = await response.json()
          // As a read grant has it: no editing, commenting allowed.
          json.page.capabilities.edit = false
          json.page.capabilities.comment = true
          await route.fulfill({ response, json })
        }
      )
      await page.goto(`${harness.webUrl}/spaces/annotations/documents/${path}`, {
        waitUntil: "domcontentloaded",
      })

      // The whole Doc, read-only, as everyone else sees it.
      const doc = page.locator(".bn-editor")
      await expect(doc).toContainText("Closing paragraph.", { timeout: 60_000 })
      await expect(doc).toHaveAttribute("contenteditable", "false")
      await expect(page.locator("[data-document-preview]")).toHaveCount(0)
      await expect(doc.getByRole("link", { name: "the guide" })).toHaveAttribute(
        "href",
        "https://example.com/guide"
      )
      await expect(doc.locator('[data-content-type="mermaid"] svg').first()).toBeVisible({
        timeout: 30_000,
      })
      const mark = doc.locator('img[src*="mark.png"]')
      await mark.scrollIntoViewIfNeeded()
      await (mobile ? mark.tap() : mark.click())
      await expect(page.getByRole("dialog")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(page.getByRole("dialog")).toHaveCount(0)

      // Selected text takes a comment, as in a Markdown Doc.
      await doc.getByText("The launch date moves to May.").evaluate((element) => {
        const node = [...element.childNodes].find((child) => child.nodeType === Node.TEXT_NODE)
          ?? element.querySelector("*")?.firstChild ?? element.firstChild!
        const value = node.textContent ?? ""
        const start = value.indexOf("launch date")
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + "launch date".length)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(range)
        document.dispatchEvent(new Event("selectionchange"))
      })
      const header = page.locator("[data-worktable-app-header]")
      const comment = mobile
        ? header.getByRole("button", { name: "Comment", exact: true })
        : page.getByRole("button", { name: "Comment", exact: true })
      await (mobile ? comment.tap() : comment.click())
      const composer = page.getByRole("dialog", { name: "Add Comment" })
      await expect(composer.getByRole("textbox")).toBeFocused()
      await settled(composer)
      await page.keyboard.insertText("Check the date.")
      const send = composer.getByRole("button", { name: "Send comment", exact: true })
      await (mobile ? send.tap() : send.click())
      await expect(composer).not.toBeVisible()
      const annotationUrl = `${harness.apiUrl}/api/spaces/annotations/annotations?docPath=${path}`
      await expect
        .poll(async () => (await (await page.request.get(annotationUrl)).json()).annotations)
        .toMatchObject([{ body: "Check the date.", target: { quote: "launch date" } }])
      // The new comment's passage is marked in the Doc.
      await expect
        .poll(async () => [
          ...(await highlighted(page, "worktable-comment")),
          ...(await highlighted(page, "worktable-comment-active")),
        ])
        .toContain("launch date")
    })

    test("a Markdown Doc takes a comment on selected text without Edit, and keeps it on its passage through a rewrite", async ({
      page,
    }) => {
      test.setTimeout(120_000)
      const docPath = mobile ? "mobile-reading" : "desktop-reading"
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
      const comment = mobile
        ? header.getByRole("button", { name: "Comment", exact: true })
        : page.getByRole("button", { name: "Comment", exact: true })
      if (mobile) {
        // On touch screens, Comment takes the header's contextual slot with
        // full text, clear of Android's bottom selection drawer, and
        // temporarily replaces the narrow header's Edit icon.
        await expect(comment).toBeVisible()
        await expect(comment).toHaveText("Comment")
        await expect(edit).toHaveCount(0)
        await comment.tap()
      } else {
        await expect(
          header.getByRole("button", { name: "Comment", exact: true })
        ).toHaveCount(0)
        await comment.click()
      }
      const composer = page.getByRole("dialog", { name: "Add Comment" })
      await expect(composer.getByRole("textbox")).toBeFocused()
      await settled(composer)
      if (!mobile)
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
      const send = composer.getByRole("button", {
        name: "Send comment",
        exact: true,
      })
      if (mobile) {
        await send.tap()
        await send.tap({ force: true, timeout: 1_000 }).catch(() => {})
      } else {
        await page.keyboard.press("Enter")
        await page.keyboard.press("Enter")
      }
      await expect(composer).not.toBeVisible()
      if (mobile) {
        await expect(comment).toHaveCount(0)
        await expect(edit).toBeVisible()
      }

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

      if (mobile) return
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
}

test("while a rich Doc's editor opens, its preview opens links, pictures and comments, and code copies", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const docPath = "while-opening"
  const picture = await fetch(`${harness.webUrl}/apple-touch-icon-180x180.png`)
  const saved = await fetch(
    `${harness.apiUrl}/api/spaces/annotations/documents/file?path=${docPath}/mark.png`,
    { method: "PUT", body: new Uint8Array(await picture.arrayBuffer()) }
  )
  expect(saved.ok).toBe(true)
  const text = (value: string) => [{ type: "text", text: value, styles: {} }]
  const created = await page.request.post(
    `${harness.apiUrl}/api/spaces/annotations/docs`,
    {
      data: {
        path: docPath,
        title: "While opening",
        content: [
          { type: "heading", props: { level: 1 }, content: text("While opening") },
          {
            type: "paragraph",
            content: [
              ...text("Read "),
              { type: "link", href: "https://example.com/guide", content: text("the guide") },
              ...text(". The launch date moves to May."),
            ],
          },
          { type: "image", props: { url: `${docPath}/mark.png`, name: "mark.png" } },
          { type: "codeBlock", props: { language: "bash" }, content: text("bun install") },
        ],
      },
    }
  )
  expect(created.ok()).toBe(true)
  const { path } = (await created.json()) as { path: string }
  const comment = await page.request.post(
    `${harness.apiUrl}/api/spaces/annotations/annotations`,
    {
      data: {
        target: { type: "doc", docPath: path, quote: "launch date" },
        category: "comment",
        body: "Confirm with finance.",
      },
    }
  )
  expect(comment.ok()).toBe(true)

  // Hold the editor back: its room refuses to connect until let through.
  let held = true
  await page.routeWebSocket(/yjs/, (socket) => {
    if (held) socket.close()
    else socket.connectToServer()
  })
  await page.goto(`${harness.webUrl}/spaces/annotations/documents/${path}`, {
    waitUntil: "domcontentloaded",
  })
  const preview = page.locator("[data-document-preview]")
  await expect(preview).toContainText("moves to May.", { timeout: 60_000 })
  await expect(page.locator('[contenteditable="true"]')).not.toBeVisible()

  await expect(preview.getByRole("link", { name: "the guide" })).toHaveAttribute(
    "href",
    "https://example.com/guide"
  )
  // The comment's passage is marked, and pressing it opens the comment.
  await expect
    .poll(() => highlighted(page, "worktable-comment"))
    .toEqual(["launch date"])
  const copy = preview.getByRole("button", { name: "Copy", exact: true })
  await copy.click()
  await expect(preview.getByRole("button", { name: "Copied", exact: true })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("bun install")

  // A picture opened from the preview stays open as the editor takes over.
  await preview.locator('img[src*="mark.png"]').click()
  const viewer = page.getByRole("dialog")
  await expect(viewer).toBeVisible()
  held = false
  await expect(page.locator('.bn-editor[contenteditable="true"]')).toBeVisible({
    timeout: 60_000,
  })
  await expect(viewer).toBeVisible()
})

test("a rich Doc's comment follows its sentence through a rewrite, and once the sentence is gone waits under Text Changed rather than move to a copy of it", async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 900 })
  const docPath = "rich-original"
  const base = `${harness.apiUrl}/api/spaces/annotations/docs`
  const blocks = (...text: string[]) => [
    { type: "heading", props: { level: 1 }, content: "Rich Original" },
    ...text.map((content) => ({ type: "paragraph", content })),
    { type: "paragraph", content: "Also: the launch date moves to May." },
  ]
  expect(
    (
      await page.request.post(base, {
        data: {
          title: "Rich Original",
          content: blocks("The launch date moves to May."),
        },
      })
    ).ok()
  ).toBe(true)
  const comment = await page.request.post(
    `${harness.apiUrl}/api/spaces/annotations/annotations`,
    {
      data: {
        target: { type: "doc", docPath, quote: "launch date moves" },
        category: "comment",
        body: "Confirm with finance.",
      },
    }
  )
  expect(comment.ok()).toBe(true)

  await page.goto(`${harness.webUrl}/spaces/annotations/documents/${docPath}`, {
    waitUntil: "domcontentloaded",
  })
  const editor = page.locator('.bn-editor[contenteditable="true"]')
  await expect(editor).toContainText("moves to May", { timeout: 60_000 })
  // Marked as on a Markdown Doc.
  await expect
    .poll(() => highlighted(page, "worktable-comment"))
    .toEqual(["launch date moves"])

  const rewrite = async (...text: string[]) => {
    const { revision } = (await (
      await page.request.get(`${base}/${docPath}`)
    ).json()) as { revision: string }
    expect(
      (
        await page.request.fetch(`${base}/${docPath}`, {
          method: "PUT",
          data: { content: blocks(...text), expectedRevision: revision },
        })
      ).ok()
    ).toBe(true)
  }

  // The sentence is rewritten: the comment goes with it.
  await rewrite("We ship in June.")
  await expect(editor).toContainText("We ship in June.")
  await expect
    .poll(() => highlighted(page, "worktable-comment"))
    .toEqual(["We ship in June"])

  // The sentence is removed: the comment waits under Text Changed, though
  // the words it was written on are still in the next paragraph.
  await rewrite()
  await expect(editor).not.toContainText("We ship in June.")
  await expect.poll(() => highlighted(page, "worktable-comment")).toEqual([])
  await page.getByRole("button", { name: /open comments/ }).click()
  const changed = page.getByRole("region", { name: /Text Changed/ })
  await expect(changed.getByText("Confirm with finance.")).toBeVisible({
    timeout: 10_000,
  })
  await changed.getByRole("button", { name: /Confirm with finance\./ }).click()
  await page.getByRole("button", { name: "Original", exact: true }).click()
  await expect
    .poll(() => highlighted(page, "worktable-comment-original"))
    .toEqual(["launch date moves"])
})


for (const mobile of [true, false]) {
  test.describe(mobile ? "HTML Doc on a phone" : "HTML Doc", () => {
    test.use({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1280, height: 900 },
      hasTouch: mobile,
      isMobile: mobile,
    })

    test("a comment on an element of an HTML Doc follows it through a rewrite", async ({
      page,
    }, info) => {
      test.setTimeout(120_000)
      const id = mobile ? "pricing-phone" : "pricing"
      const widgets = `${harness.apiUrl}/api/spaces/annotations/widgets`
      const pageHtml = (price: string, note: string) =>
        `<!doctype html><html><head><title>Pricing</title></head><body><main><h1>Pricing</h1>
<section id="plans"><article><h3>Team</h3>
<div class="price">${price}</div>
<p>Up to 12 people.</p></article></section>
${note}</main></body></html>`
      expect(
        (
          await page.request.post(widgets, {
            data: {
              id,
              name: "Pricing",
              html: pageHtml(
                "$49 per month",
                '<p class="note">Prices exclude tax.</p>'
              ),
            },
          })
        ).ok()
      ).toBe(true)

      await page.goto(`${harness.webUrl}/spaces/annotations/documents/${id}`, {
        waitUntil: "domcontentloaded",
      })
      const frame = page.frameLocator(
        'iframe[data-worktable-widget-frame="true"]'
      )
      const price = frame.locator(".price")
      await expect(price).toHaveText("$49 per month", { timeout: 60_000 })
      const mode = page.getByRole("button", { name: "Comment", exact: true, includeHidden: true })
      const composer = page.getByRole("dialog", { name: "Add Comment" })
      const thread = page.getByRole("article", { name: /^Comment by / })
      const panel = page.locator("[data-worktable-context-panel]").filter({
        has: page.getByRole("button", { name: "Close comments", exact: true }),
      })
      const choose = (element: Locator) =>
        mobile ? element.tap() : element.click()
      const commentOn = async (
        element: Locator,
        text: string,
        retry = false
      ) => {
        await choose(element)
        await expect(composer.getByRole("textbox")).toBeVisible()
        if (mobile) await settled(composer)
        // A page that draws itself again while the comment is written
        // replaces the element; the comment is still about it.
        await element.evaluate((node) => node.replaceWith(node.cloneNode(true)))
        await composer.getByRole("textbox").fill(text)
        if (retry) {
          await page.route(
            "**/api/spaces/annotations/annotations",
            async (route) => {
              if (route.request().method() === "POST") {
                await route.fulfill({
                  status: 503,
                  json: { error: "Try again" },
                })
              } else await route.continue()
            }
          )
          await composer
            .getByRole("button", { name: "Send comment", exact: true })
            .click()
          await expect(composer.getByRole("textbox")).toHaveValue(text)
          await expect(composer.getByRole("alert")).toBeVisible()
          await expect(mode).toHaveAttribute("aria-pressed", "true")
          await page.unroute("**/api/spaces/annotations/annotations")
        }
        await composer
          .getByRole("button", { name: retry ? "Try sending again" : "Send comment", exact: true })
          .click()
        await expect(composer).toBeHidden()
      }

      // A saved response from a closed composer must not end a newer selection session.
      let releaseSave!: () => void
      let noteSaved!: () => void
      const heldSave = new Promise<void>((resolve) => { releaseSave = resolve })
      const saved = new Promise<void>((resolve) => { noteSaved = resolve })
      const annotationsRoute = "**/api/spaces/annotations/annotations"
      await page.route(annotationsRoute, async (route) => {
        if (route.request().method() !== "POST") return route.continue()
        const response = await route.fetch()
        noteSaved()
        await heldSave
        await route.fulfill({ response })
      })
      try {
        await mode.click()
        await choose(frame.getByText("Up to 12 people.", { exact: true }))
        await expect(composer.getByRole("textbox")).toBeVisible()
        if (mobile) await settled(composer)
        await composer.getByRole("textbox").fill("Confirm the included seats.")
        await composer.getByRole("button", { name: "Send comment", exact: true }).click()
        await saved
        await page.keyboard.press("Escape")
        await expect(composer).toBeHidden()
        if (await mode.getAttribute("aria-pressed") === "true") await mode.click()
        await expect(mode).toHaveAttribute("aria-pressed", "false")
        await mode.click()
        await expect(mode).toHaveAttribute("aria-pressed", "true")
        const refreshed = page.waitForResponse((response) => {
          const url = new URL(response.url())
          return response.request().method() === "GET" &&
            url.pathname === "/api/spaces/annotations/annotations" &&
            url.searchParams.get("widgetId") === id
        })
        releaseSave()
        await (await refreshed).finished()
        // Let the completed save's React updates and effects reach the next paint.
        await page.evaluate(() => new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        ))
        await expect(mode).toHaveAttribute("aria-pressed", "true")
        await expect(price).toHaveCSS("cursor", /data:image\/svg\+xml/)
      } finally {
        releaseSave()
        await page.unrouteAll({ behavior: "wait" })
      }

      // A failed send keeps the draft and mode; a saved comment returns to browsing.
      await expect(mode).toHaveAttribute("aria-pressed", "true")
      await expect(price).toHaveCSS("cursor", /data:image\/svg\+xml/)
      await commentOn(price, "Show the yearly price.", true)
      await expect(mode).toHaveAttribute("aria-pressed", "false")
      await expect(price).not.toHaveCSS("cursor", /data:image\/svg\+xml/)
      if (!mobile) {
        // The canvas continues behind the floating panel, whose card keeps the app's roles.
        const canvasBackground = await frame.locator("body").evaluate((element) =>
          getComputedStyle(element).backgroundColor
        )
        await expect(page.locator('[data-document-ready="true"]')).toHaveCSS("background-color", canvasBackground)
        await expect.poll(() => panel.evaluate((element) =>
          getComputedStyle(element).getPropertyValue("--card").trim() ===
          getComputedStyle(document.documentElement).getPropertyValue("--card").trim()
        )).toBe(true)
        await panel.screenshot({ path: info.outputPath("comments-list-dark.png") })
        await page.screenshot({ path: info.outputPath("comments-canvas-dark.png") })
      }
      await mode.click()
      await commentOn(frame.locator(".note"), "Cut this line.")
      await expect(mode).toHaveAttribute("aria-pressed", "false")
      // Escape also leaves it, from inside the page.
      await mode.click()
      if (mobile) await mode.click()
      else await frame.locator("body").press("Escape")
      await expect(mode).toHaveAttribute("aria-pressed", "false")

      // An agent rewrites the page: the price reads differently and the
      // note is gone.
      const source = await page.request.get(
        `${widgets}/${id}/content?format=raw`
      )
      const revision = source.headers()["etag"]?.replace(/"/g, "")
      expect(
        (
          await page.request.fetch(`${widgets}/${id}`, {
            method: "PUT",
            data: {
              name: "Pricing",
              html: pageHtml("$39 per month, billed yearly", ""),
              expectedRevision: revision,
            },
          })
        ).ok()
      ).toBe(true)
      await expect(price).toHaveText("$39 per month, billed yearly", {
        timeout: 30_000,
      })

      // The price's comment is still pinned to it: its pin, where the
      // element was pressed along its top edge, opens the comment.
      await expect(async () => {
        if (!(await thread.isVisible())) {
          const box = (await price.boundingBox())!
          const at = [box.x + box.width / 2, box.y] as const
          if (mobile) await page.touchscreen.tap(...at)
          else await page.mouse.click(...at)
        }
        await expect(thread).toContainText("Show the yearly price.", {
          timeout: 2_000,
        })
      }).toPass({ timeout: 30_000 })

      await expect(page.getByRole("button", { name: "All Comments", exact: true })).toBeVisible()
      await expect(
        page.getByRole("complementary").filter({ has: thread })
          .getByRole("heading", { name: "Comments", exact: true })
      ).toHaveCount(0)
      await expect(page.getByRole("button", { name: "Add Comment", exact: true })).toHaveCount(0)
      if (!mobile) {
        await panel.screenshot({ path: info.outputPath("comment-thread-dark.png") })
      }

      // The note's comment waits under Page Changed.
      await page
        .getByRole("button", { name: "All Comments", exact: true })
        .click()
      const changed = page.getByRole("region", { name: /Page Changed/ })
      await expect(changed.getByText("Cut this line.")).toBeVisible()
      await expect(changed.getByText("Show the yearly price.")).toHaveCount(0)

      // An agent reading the price's comment is given its lines in the page.
      const { annotations } = (await (
        await page.request.get(
          `${harness.apiUrl}/api/spaces/annotations/annotations?widgetId=${id}`
        )
      ).json()) as {
        annotations: Array<{
          id: string
          body: string
          target: { quote?: string }
        }>
      }
      expect(
        annotations.map((annotation) => annotation.target.quote).sort()
      ).toEqual(["$49 per month", "Prices exclude tax.", "Up to 12 people."])
      const context = async (body: string) =>
        (
          (await (
            await page.request.get(
              `${harness.apiUrl}/api/spaces/annotations/annotations/${
                annotations.find((annotation) => annotation.body === body)!.id
              }/context`
            )
          ).json()) as { context: Record<string, unknown> }
        ).context
      expect(await context("Show the yearly price.")).toMatchObject({
        selectorMatch: "fuzzy",
        startLine: 3,
        excerpt: '<div class="price">$39 per month, billed yearly</div>',
      })
      expect(await context("Cut this line.")).toMatchObject({
        targetExists: false,
        selectorMatch: "stale",
      })
    })
  })
}

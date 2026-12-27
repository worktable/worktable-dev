import { expect, test, type Locator, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness
let sourcePath: string

function appUrl(path = "/"): string {
  return new URL(path, harness.webUrl).href
}

async function flushDocPersist(docPath: string): Promise<void> {
  const response = await fetch(
    `${harness.apiUrl}/api/spaces/link-regression/docs/${docPath}?format=markdown`
  )
  if (!response.ok) {
    throw new Error(
      `Failed to flush ${docPath}: ${response.status} ${await response.text()}`
    )
  }
}

async function writeFixture(): Promise<void> {
  const jsonHeaders = { "Content-Type": "application/json" }
  const spaceResponse = await fetch(`${harness.apiUrl}/api/spaces`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ name: "Link Regression" }),
  })
  expect(spaceResponse.status).toBe(201)

  const targetResponse = await fetch(
    `${harness.apiUrl}/api/spaces/link-regression/docs/target`,
    {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify({
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Target document", styles: {} }],
          },
        ],
      }),
    }
  )
  expect(targetResponse.ok).toBe(true)

  const sourceResponse = await fetch(
    `${harness.apiUrl}/api/spaces/link-regression/docs/source`,
    {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify({
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Open ", styles: {} },
              {
                type: "link",
                href: "./target",
                content: [{ type: "text", text: "the target", styles: {} }],
              },
            ],
          },
        ],
      }),
    }
  )
  expect(sourceResponse.ok).toBe(true)
}

test.beforeAll(async () => {
  harness = await startWebHarness("doc-link-browser")
  await writeFixture()

  sourcePath = harness.workspacePath("spaces/link-regression/docs/source.json")
})

test.afterAll(async () => {
  await harness?.stop()
})

test("an internal link settles without hanging or rewriting the document", async ({
  page,
}) => {
  await page.clock.install()
  const sourceBefore = await readFile(sourcePath)

  await page.goto(appUrl("/spaces/link-regression/documents/source"), {
    waitUntil: "domcontentloaded",
  })
  const docLink = page.getByRole("link", { name: "the target" })
  await expect(docLink).toBeVisible({
    timeout: 30_000,
  })
  await expect(docLink).toHaveAttribute("href", "./target")
  await expect(page.locator('[contenteditable="true"]')).toBeVisible()

  await test.step("the browser event loop remains responsive", async () => {
    const completedTurns = await page.evaluate(async () => {
      let turns = 0
      while (turns < 5) {
        await new Promise((resolveTurn) => setTimeout(resolveTurn, 0))
        turns += 1
      }
      return turns
    })
    expect(completedTurns).toBe(5)
  })

  await test.step("viewing the document does not change its stored bytes", async () => {
    await page.clock.runFor(1_500)
    await flushDocPersist("source")
    expect(await readFile(sourcePath)).toEqual(sourceBefore)
  })
})


test("pasting nested blocks assigns new IDs and preserves existing identities", async ({ page }) => {
  const response = await fetch(`${harness.apiUrl}/api/spaces/link-regression/docs/id-regression`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: [
      { id: "original-parent", type: "paragraph", content: "Parent text", children: [
        { id: "original-child", type: "paragraph", content: "Nested text" },
      ] },
      { id: "paste-target", type: "paragraph", content: "Paste here" },
    ] }),
  });
  expect(response.ok).toBe(true);
  await page.goto(appUrl("/spaces/link-regression/documents/id-regression"));
  const editor = page.locator('.bn-editor[contenteditable="true"]');
  await expect(editor).toBeVisible({ timeout: 30_000 });
  const parent = editor.locator('.bn-block-outer[data-id="original-parent"]');
  const html = await parent.evaluate((node) => node.outerHTML);
  const target = editor.locator('.bn-block-outer[data-id="paste-target"] .bn-inline-content');
  for (let i = 0; i < 2; i++) {
    const last = editor.locator('.bn-inline-content').last();
    // Place the caret at the end through the editor. The shared browser's
    // platform key bindings can make End a no-op. A DOM range set after a
    // click can be undone by ProseMirror, which copies its selection back to
    // the page 20 ms after gaining focus; typing at the clicked caret would
    // split the paragraph.
    expect(await last.evaluate((node) => {
      const { editor } = node.closest(".bn-editor") as HTMLElement & {
        editor: import("@tiptap/core").Editor
      };
      editor.view.focus();
      const end = editor.view.posAtDOM(node, node.childNodes.length);
      editor.commands.setTextSelection(end);
      const { selection } = editor.state;
      return editor.view.hasFocus() && selection.empty && selection.from === end;
    })).toBe(true);
    await page.keyboard.press("Enter");
    await editor.evaluate((node, html) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("blocknote/html", html);
      clipboardData.setData("text/plain", "Parent text\nNested text");
      node.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    }, html);
    await expect(editor.getByText("Nested text", { exact: true })).toHaveCount(i + 2);
  }
  const allIds = await editor.locator('.bn-block-outer[data-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-id")));
  expect(new Set(allIds).size).toBe(allIds.length);
  expect(allIds.every(Boolean)).toBe(true);
  await expect(parent.locator('.bn-block-outer[data-id="original-child"]')).toHaveText("Nested text");
  await expect(target).toHaveText("Paste here");
  await flushDocPersist("id-regression");
  await page.reload();
  await expect(editor).toBeVisible();
  await expect(editor.getByText("Nested text", { exact: true })).toHaveCount(3);
  const savedIds = await editor.locator('.bn-block-outer[data-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-id")));
  expect(savedIds).toEqual(allIds);

  // Exercise the installed ID plugin on a multi-step transaction, including
  // nested inserts and a later change to an already-inserted block. Each new
  // block must receive exactly one ID; existing annotation anchors stay intact.
  const transactionResult = await editor.evaluate((element) => {
    const tiptap = (element as HTMLElement & {
      editor: import("@tiptap/core").Editor
    }).editor;
    const view = tiptap.view;
    const source = view.state.doc.firstChild!.firstChild!;
    type NodeJSON = { attrs?: Record<string, unknown>; content?: NodeJSON[] };
    const copy: NodeJSON = structuredClone(source.toJSON());
    const clearIds = (node: NodeJSON) => {
      if (node.attrs && "id" in node.attrs) node.attrs.id = null;
      node.content?.forEach(clearIds);
    };
    clearIds(copy);
    const inserted = view.state.schema.nodeFromJSON(copy);
    const tr = view.state.tr.insert(1, inserted);
    tr.insert(tr.doc.content.size - 1, view.state.schema.nodeFromJSON(copy));
    tr.insertText("Edited ", 3);
    tr.setNodeMarkup(1, undefined, { ...tr.doc.nodeAt(1)!.attrs, id: null });
    view.dispatch(tr);
    const ids: string[] = [];
    view.state.doc.descendants((node) => {
      if (node.type.name === "blockContainer") ids.push(node.attrs.id);
    });
    return { ids };
  });
  expect(transactionResult.ids.length).toBe(savedIds.length + 4);
  expect(new Set(transactionResult.ids).size, JSON.stringify(transactionResult)).toBe(transactionResult.ids.length);
  expect(transactionResult.ids.every(Boolean)).toBe(true);
  expect(savedIds.every((id) => transactionResult.ids.includes(id!))).toBe(true);
});

test("a rich Doc's links open its pages and undo takes back only your own edits", async ({
  page,
  context,
}) => {
  const link = (href: string, text: string) => ({
    type: "paragraph",
    content: [{ type: "link", href, content: text }],
  })
  const response = await fetch(
    `${harness.apiUrl}/api/spaces/link-regression/docs/notes/undo`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: [
          { type: "paragraph", content: "First line." },
          { type: "paragraph", content: "Shared line." },
          link("/target", "From the Space"),
          link("../target", "From this folder"),
        ],
      }),
    }
  )
  expect(response.ok).toBe(true)
  const url = appUrl("/spaces/link-regression/documents/notes/undo")
  const open = async (tab: Page) => {
    await tab.goto(url)
    const editor = tab.locator('.bn-editor[contenteditable="true"]')
    await expect(editor).toContainText("Shared line.", { timeout: 30_000 })
    return editor
  }
  const caretAfter = (editor: Locator, text: string) =>
    editor.evaluate((node, text) => {
      const { editor } = node as HTMLElement & {
        editor: import("@tiptap/core").Editor
      }
      let end = 0
      editor.state.doc.descendants((child, position) => {
        if (child.isText && child.text === text) end = position + text.length
      })
      editor.view.focus()
      editor.commands.setTextSelection(end)
    }, text)
  const caretText = (editor: Locator) =>
    editor.evaluate((node) => {
      const { $head } = (
        node as HTMLElement & { editor: import("@tiptap/core").Editor }
      ).editor.state.selection
      return $head.parent.textBetween(0, $head.parentOffset)
    })

  const mine = await open(page)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(mine).toContainText("First line.")
  await caretAfter(mine, "First line.")
  await page.keyboard.type(" Mine.")
  await expect(mine).toContainText("First line. Mine.")

  const other = await context.newPage()
  const theirs = await open(other)
  await expect(theirs).toContainText("First line. Mine.")
  await caretAfter(theirs, "Shared line.")
  await other.keyboard.type(" Theirs.")
  await expect(mine).toContainText("Shared line. Theirs.")

  await page.bringToFront()
  for (const [keys, line] of [
    ["ControlOrMeta+z", "First line."],
    ["ControlOrMeta+Shift+z", "First line. Mine."],
    ["ControlOrMeta+z", "First line."],
  ] as const) {
    await page.keyboard.press(keys)
    await expect(mine.getByText(line, { exact: true })).toBeVisible()
    await expect.poll(() => caretText(mine)).toBe(line)
  }
  await expect(theirs).not.toContainText("Mine.")
  await expect(mine).toContainText("Shared line. Theirs.")
  // The other person's next change leaves the cursor alone.
  await other.bringToFront()
  await other.keyboard.type(" More.")
  await expect(mine).toContainText("Theirs. More.")
  expect(await caretText(mine)).toBe("First line.")
  await other.close()

  for (const name of ["From the Space", "From this folder"]) {
    const editor = await open(page)
    await editor.getByRole("link", { name }).click()
    await expect(page).toHaveURL(/\/link-regression\/documents\/target$/)
    await expect(page.locator(".bn-editor")).toContainText("Target document")
  }
  expect(context.pages()).toHaveLength(1)
})

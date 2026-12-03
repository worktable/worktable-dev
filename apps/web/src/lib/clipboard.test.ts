import { afterEach, expect, test } from "bun:test"
import { copyLink } from "./clipboard"

const original = {
  navigator: globalThis.navigator,
  ClipboardItem: (globalThis as { ClipboardItem?: unknown }).ClipboardItem,
}

afterEach(() => {
  Object.defineProperty(globalThis, "navigator", {
    value: original.navigator,
    configurable: true,
  })
  ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem =
    original.ClipboardItem
})

/** A clipboard with or without formatted text, recording what lands on it. */
function clipboard(formatted: boolean) {
  const written: { text?: string; html?: string } = {}
  class Item {
    constructor(readonly parts: Record<string, Blob>) {}
  }
  ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem = formatted
    ? Item
    : undefined
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text: string) => {
          written.text = text
        },
        ...(formatted
          ? {
              write: async (items: Item[]) => {
                written.text = await items[0]!.parts["text/plain"]!.text()
                written.html = await items[0]!.parts["text/html"]!.text()
              },
            }
          : {}),
      },
    },
  })
  return written
}

const url = "https://share.worktable.cloud/s/d-0123/abc"

test("a link pastes as its name where formatting is kept, and as its address elsewhere", async () => {
  const written = clipboard(true)
  await copyLink(url, ' Q3 <plan> & "notes" ')
  expect(written).toEqual({
    text: url,
    html: `<a href="${url}">Q3 &lt;plan&gt; &amp; &quot;notes&quot;</a>`,
  })
})

test("without a name or formatted text, the address alone is copied", async () => {
  const plain = clipboard(false)
  await copyLink(url, "Q3 plan")
  expect(plain).toEqual({ text: url })
  const untitled = clipboard(true)
  await copyLink(url, "  ")
  expect(untitled).toEqual({ text: url })
})

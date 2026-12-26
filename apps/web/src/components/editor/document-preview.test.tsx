import { describe, expect, it } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { DocumentPreview } from "./document-preview"

describe("saved document preview", () => {
  it("gives what a reader presses what the editor does with it", () => {
    const text = (value: string) => [{ type: "text", text: value, styles: {} }]
    const html = renderToStaticMarkup(
      <DocumentPreview
        content={[
          {
            id: "a",
            type: "paragraph",
            content: [
              { type: "link", href: "https://example.com/guide", content: text("the guide") },
              { type: "link", href: "javascript:alert(1)", content: text("a trap") },
            ],
            children: [],
          },
          { id: "b", type: "image", props: { url: "readme/shot.png" }, children: [] },
          { id: "c", type: "file", props: { url: "readme/report.pdf", name: "report.pdf" }, children: [] },
          { id: "d", type: "codeBlock", props: { language: "bash" }, content: text("bun install"), children: [] },
        ]}
        resolveUrl={(url) => `/files/${url}`}
      />
    )
    // A link opens where it points, in a new tab as in the editor; never as script.
    expect(html).toContain(
      '<a href="https://example.com/guide" target="_blank" rel="noopener noreferrer nofollow">'
    )
    expect(html).not.toContain("javascript:")
    // A picture opens in the viewer, a PDF knows its file, code has its buttons.
    expect(html).toMatch(/<img[^>]*data-viewable="true"/)
    expect(html).toContain('data-file-url="readme/report.pdf"')
    expect(html).toMatch(/<button type="button"[^>]*aria-label="Copy"/)
    expect(html).toMatch(/<button type="button"[^>]*aria-label="Wrap lines"/)
  })
})

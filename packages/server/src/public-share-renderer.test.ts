import { describe, expect, it } from "bun:test"
import { JSDOM } from "jsdom"
import { renderPublicDocProjection } from "./public-share-renderer.ts"

describe("public Doc projection", () => {
  it("renders Markdown as the app does, inert and unable to restyle the page", async () => {
    const html = await renderPublicDocProjection(
      [
        "# Hello",
        "<script>alert(1)</script>",
        '<style>body { display: none }</style><div style="position:fixed;inset:0">Overlay</div>',
        "- [x] done",
        "<details open><summary>More</summary>\n\nInside\n\n</details>",
        "| Left | Right |\n| :--- | ---: |\n| a | b |",
      ].join("\n\n"),
      "markdown"
    )
    const body = new JSDOM(html).window.document.body
    expect(body.querySelector("h1")?.textContent).toBe("Hello")
    expect(html).not.toContain("<script")
    expect(body.querySelector("style")).toBeNull()
    expect(body.querySelector("[style*='position']")).toBeNull()
    expect(body.textContent).toContain("Overlay")
    // The shared document markup the share page styles.
    expect(
      body.querySelector(".contains-task-list > .task-list-item > input:checked")
    ).not.toBeNull()
    expect(body.querySelector("details > summary")?.textContent).toBe("More")
    expect(body.querySelector(".worktable-table-scroll > table")).not.toBeNull()
    expect(body.querySelector("td:last-child")?.getAttribute("style")).toBe(
      "text-align: right;"
    )
  })

  it("preserves rich document structure while removing active and internal links", async () => {
    const html = await renderPublicDocProjection(
      [
        {
          type: "heading",
          props: { level: 2 },
          content: [{ type: "text", text: "Launch", styles: { bold: true } }],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "link",
              href: "/spaces/private/docs/plan",
              content: [{ type: "text", text: "Private plan", styles: {} }],
            },
            { type: "text", text: " and ", styles: {} },
            {
              type: "link",
              href: "https://example.com/reference",
              content: [{ type: "text", text: "reference", styles: {} }],
            },
            {
              type: "link",
              href: "javascript:alert(1)",
              content: [{ type: "text", text: "Run", styles: {} }],
            },
          ],
        },
        {
          type: "table",
          content: {
            type: "tableContent",
            rows: [{ cells: [[{ type: "text", text: "Status", styles: {} }]] }],
          },
        },
      ],
      "blocknote"
    )

    expect(html).toContain("<h2")
    expect(html).toContain("<table")
    expect(html).toContain("Private plan")
    expect(html).not.toContain("/spaces/private")
    expect(html).toContain("Run")
    expect(html).not.toContain("javascript:")
    expect(html).toContain("https://example.com/reference")
    expect(html).toContain('rel="noopener noreferrer"')
  })
})

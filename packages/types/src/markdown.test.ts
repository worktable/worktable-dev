import { describe, expect, test } from "bun:test"

import { markdownPlainText } from "./markdown"

describe("markdownPlainText", () => {
  test("removes headings, links, images, tasks, and emphasis syntax", () => {
    expect(
      markdownPlainText(
        "# Heading\n- [x] Read [the guide](https://example.com)\n![Diagram](diagram.png) and **finish**"
      )
    ).toBe("Heading\nRead the guide\nDiagram and finish")
  })
})

import { expect, test } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

/** A valid PDF with one line of text on each page. */
function pdfOf(pages: string[]): Buffer {
  // Objects are numbered from 1: the catalog, the page list, the font, then
  // a page and its content for each page.
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  for (const [index, text] of pages.entries()) {
    const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + index * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
    )
  }
  let body = "%PDF-1.4\n"
  const offsets: number[] = []
  for (const [index, object] of objects.entries()) {
    offsets.push(body.length)
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets)
    body += `${String(offset).padStart(10, "0")} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, "latin1")
}

let harness: WebHarness

test.beforeAll(async () => {
  harness = await startWebHarness("pdf-viewer", { storageVersion: 2 })
  const created = await fetch(`${harness.apiUrl}/api/spaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "papers", name: "Papers" }),
  })
  expect(created.ok).toBe(true)
  const saved = await fetch(
    `${harness.apiUrl}/api/spaces/papers/documents/file?path=report.pdf`,
    {
      method: "PUT",
      body: new Uint8Array(
        pdfOf([
          "First page of the report",
          "Second page",
          "Third and last page",
        ])
      ),
    }
  )
  expect(saved.ok).toBe(true)
})

test.afterAll(async () => {
  await harness?.stop()
})

test("a PDF opens and reads on its page, inside a frame that can reach nothing", async ({
  page,
}) => {
  await page.goto(`${harness.webUrl}/spaces/papers/documents/report.pdf`)
  const frameElement = page.locator('iframe[data-viewer-frame="pdf"]')
  await expect(frameElement).toHaveAttribute("data-settled", "", {
    timeout: 60_000,
  })
  const frame = page.frameLocator('iframe[data-viewer-frame="pdf"]')

  // The file itself: its pages, and text a reader can select.
  await expect(page.getByText("of 3")).toBeVisible()
  await expect(frame.getByText("First page of the report")).toBeVisible()

  // The page's tools drive the viewer, and the viewer reports back.
  const pageNumber = page.getByRole("textbox", { name: "Page" })
  await pageNumber.fill("3")
  await pageNumber.press("Enter")
  await expect(frame.getByText("Third and last page")).toBeInViewport()
  await expect(pageNumber).toHaveValue("3")

  // The file's content is data: the frame that parses it has no origin, no
  // session, no API and no network, and the frame can't be framed elsewhere.
  const inside = page
    .frames()
    .find((each) => each.url().includes("/api/viewers/pdf"))!
  const reach = await inside.evaluate(async () => {
    const tried = async (attempt: () => unknown) => {
      try {
        await attempt()
        return "reached"
      } catch {
        return "blocked"
      }
    }
    return {
      origin: self.origin,
      cookie: await tried(() => document.cookie),
      storage: await tried(() => localStorage.length),
      api: await tried(() =>
        fetch("/api/system/deployment", { credentials: "include" })
      ),
      network: await tried(() =>
        fetch("https://example.com/", { mode: "no-cors" })
      ),
      parent: await tried(() => window.parent.document.title),
    }
  })
  expect(reach).toEqual({
    origin: "null",
    cookie: "blocked",
    storage: "blocked",
    api: "blocked",
    network: "blocked",
    parent: "blocked",
  })
  expect(await frameElement.getAttribute("sandbox")).toBe("allow-scripts")
})

test("a document put in the viewer's place is never handed the file", async ({
  page,
}) => {
  // Stands in for a page another site navigated the viewer frame to: no
  // origin, the same frame, but not the document the app loaded there, so
  // it can only guess the secret the app gave that document.
  await page.route("**/api/viewers/pdf?*", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: { "Content-Security-Policy": "sandbox allow-scripts" },
      body: `<!doctype html><script>
        addEventListener("message", (event) => {
          if (event.data && event.data.type === "viewer.open") console.log("handed the file")
        })
        for (const token of ["", "guess"])
          parent.postMessage({ type: "viewer.handshake", token }, "*")
      </script>`,
    })
  )
  const logged: string[] = []
  page.on("console", (message) => logged.push(message.text()))
  await page.goto(`${harness.webUrl}/spaces/papers/documents/report.pdf`)
  // A handshake without the secret ends the open: the card, at once.
  await expect(page.getByText("Couldn’t load preview")).toBeVisible({
    timeout: 15_000,
  })
  expect(logged).not.toContain("handed the file")
  await page.unroute("**/api/viewers/pdf?*")
})

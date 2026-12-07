import { expect, test } from "@playwright/test"
import { buildWidgetShareRuntimeScript } from "../../../packages/server/src/widget-share-runtime"

test("a live share SDK starts first in an opaque frame and uses only the visitor broker", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" })
  const html = `<!doctype html><html data-theme="light"><head>${buildWidgetShareRuntimeScript()}<script>
    window.authoredTheme = document.documentElement.getAttribute('data-theme');
    window.addEventListener('DOMContentLoaded', async () => {
      document.querySelector('#theme').textContent = window.authoredTheme;
      const records = await worktable.records.query('deals');
      document.querySelector('#records').textContent = records[0].data.name;
      document.querySelector('button').addEventListener('click', async () => {
        try { await worktable.records.create('deals', {name:'attempt'}); }
        catch(error) {
          document.querySelector('#write').textContent = error.code;
          worktable.ui.notify('Could not save that.', {tone:'error'});
        }
      });
      document.querySelector('#subscribe').onclick=()=>{
        worktable.records.subscribe('deals',{limit:1},rows=>document.querySelector('#subscription').textContent=rows[0].data.name);
        for(let n=0;n<39;n++)void worktable.records.query('deals',{limit:2}).catch(()=>{});
      };
    });
  </script></head><body><p id="theme"></p><p id="records"></p><p id="write"></p><p id="subscription"></p><button>Attempt write</button><button id="subscribe">Subscribe while full</button><a href="https://outside.example.test/report">External page</a></body></html>`
  await page.route("https://html.example.test/frame", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: {
        "Content-Security-Policy":
          "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; frame-ancestors https://share.example.test",
      },
      body: html,
    })
  )
  await page.route("https://share.example.test/preview", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><script>
    window.messages = [];
    window.held = [];
    window.addEventListener('message', event => {
      if (event.source !== document.querySelector('iframe').contentWindow) return;
      window.messages.push({ origin:event.origin, value:event.data });
      const request = event.data;
      if (request.type === 'worktable.api.request') {
        if(JSON.parse(request.body||'{}').limit){window.held.push(request);return}
        event.source.postMessage({ type:'worktable.api.response', id:request.id, ok:true, status:200, body:{records:[{id:'opaque',data:{name:'Granted data'}}]} }, '*');
      }
    });
  </script><iframe title="Live tool" name="worktable-theme:light" sandbox="allow-scripts" src="https://html.example.test/frame"></iframe>`,
    })
  )
  await page.goto("https://share.example.test/preview")
  const frame = page.frameLocator('iframe[title="Live tool"]')
  // The visitor chose light on the share page, over a dark system, before
  // the tool's own scripts ran; a later choice reaches the tool too.
  await expect(frame.locator("#theme")).toHaveText("light")
  await expect(frame.locator("#records")).toHaveText("Granted data")
  const authored = page
    .frames()
    .find((candidate) => candidate !== page.mainFrame())!
  await page.evaluate(() =>
    document
      .querySelector("iframe")!
      .contentWindow!.postMessage(
        { type: "worktable.theme", theme: "dark" },
        "*"
      )
  )
  await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark")
  await authored.evaluate(() =>
    (document.querySelector("a") as HTMLAnchorElement).click()
  )
  // One round trip through the real parent message queue, not a timing sleep.
  await authored.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const channel = new MessageChannel()
        channel.port1.onmessage = () => {
          channel.port1.close()
          channel.port2.close()
          resolve()
        }
        channel.port2.postMessage(null)
      })
  )
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { messages: Array<{ value: { type: string } }> }
      ).messages.some(
        (message) => message.value.type === "worktable.share.open-link"
      )
    )
  ).toBe(false)
  await frame.getByRole("button", { name: "Attempt write" }).click()
  await expect(frame.locator("#write")).toHaveText("LINK_READ_ONLY")
  // The page's own message reaches the visitor.
  await expect(frame.getByRole("status")).toHaveText("Could not save that.")
  // A trusted click still works after a long press, without a recent
  // pointerdown or keydown. Synthetic authored clicks above stay rejected.
  await frame.getByRole("link", { name: "External page" }).click({ delay: 2000 })
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { messages: Array<{ value: { type: string } }> }
        ).messages.some(
          (message) => message.value.type === "worktable.share.open-link"
        )
      )
    )
    .toBe(true)
  const messages = await page.evaluate(
    () =>
      (
        window as unknown as {
          messages: Array<{ origin: string; value: Record<string, unknown> }>
        }
      ).messages
  )
  expect(messages[0]?.value.type).toBe("worktable.navigation.handshake")
  expect(messages.every((message) => message.origin === "null")).toBe(true)
  expect(
    messages.filter((message) => message.value.type === "worktable.api.request")
  ).toHaveLength(1)
  expect(
    messages.some((message) => message.value.type === "worktable.interaction")
  ).toBe(true)
  expect(
    messages.some(
      (message) =>
        message.value.type === "worktable.share.open-link" &&
        message.value.url === "https://outside.example.test/report"
    )
  ).toBe(true)
  expect(JSON.stringify(messages)).not.toContain("private-space")
  expect(JSON.stringify(messages)).not.toContain("private-path")
  expect(
    page
      .frames()
      .find((candidate) => candidate !== page.mainFrame())
      ?.url()
  ).toBe("https://html.example.test/frame")
  await frame.getByRole("button", { name: "Subscribe while full" }).click()
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { held: unknown[] }).held.length
      )
    )
    .toBe(40)
  // A change while the subscription's read is in flight queues one refresh
  // instead of another request, so it can't overrun the full broker.
  await page.evaluate(() =>
    document
      .querySelector("iframe")!
      .contentWindow!.postMessage(
        { type: "worktable.records.changed", collection: "deals" },
        "*"
      )
  )
  const respond = (from: number, name: string) =>
    page.evaluate(
      ({ from, name }) => {
        const frame = document.querySelector("iframe")!.contentWindow!
        const held = (window as unknown as { held: Array<{ id: string }> })
          .held
        for (const request of held.slice(from))
          frame.postMessage(
            {
              type: "worktable.api.response",
              id: request.id,
              ok: true,
              status: 200,
              body: { records: [{ id: "opaque", data: { name } }] },
            },
            "*"
          )
      },
      { from, name }
    )
  await respond(0, "Retained initial data")
  await expect(frame.locator("#subscription")).toHaveText(
    "Retained initial data"
  )
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { held: unknown[] }).held.length
      )
    )
    .toBe(41)
  await respond(40, "Refreshed data")
  await expect(frame.locator("#subscription")).toHaveText("Refreshed data")
})

test("a visitor opens a shared page's pictures full screen, over the page", async ({
  page,
}, testInfo) => {
  const image = (alt: string, size: number, attributes = "") =>
    `<img alt="${alt}" ${attributes} src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='${size * 1.5}' height='${size}'%3E%3Crect width='100%25' height='100%25' fill='%23369'/%3E%3C/svg%3E">`
  const html = `<!doctype html><html><head>${buildWidgetShareRuntimeScript()}<script>
    window.keys = 0;
    for (const type of ['keydown', 'keyup']) window.addEventListener(type, () => { window.keys++ });
    // The page keeps this picture's click, from a listener that runs last.
    window.addEventListener('click', event => { if (event.target.id === 'kept') event.preventDefault() });
    window.addEventListener('DOMContentLoaded', () => {
      document.querySelector('#card').addEventListener('click', () => { document.querySelector('#status').textContent = 'Card opened' });
    });
  </script></head><body>${image("Harbor", 120)}${image("Badge", 16)}${image("Hills", 120)}
  ${image("Map", 1200)}<a href="#linked">${image("Linked", 120)}</a>${image("Card", 120, 'id="card" style="cursor:pointer"')}${image("Kept", 120, 'id="kept"')}<p id="status"></p></body></html>`
  await page.route("https://html.example.test/gallery", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: {
        "Content-Security-Policy":
          "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; frame-ancestors https://share.example.test",
      },
      body: html,
    })
  )
  await page.route("https://share.example.test/gallery", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><iframe title="Gallery" sandbox="allow-scripts" src="https://html.example.test/gallery" style="width:900px;height:600px"></iframe>`,
    })
  )
  await page.goto("https://share.example.test/gallery")
  const frame = page.frameLocator('iframe[title="Gallery"]')
  const keys = () =>
    page
      .frames()
      .find((candidate) => candidate !== page.mainFrame())!
      .evaluate(() => (window as unknown as { keys: number }).keys)

  await frame.getByRole("img", { name: "Harbor" }).click()
  const harbor = frame.getByRole("dialog", { name: "Harbor" })
  await expect(harbor).toBeVisible()
  // The badge, the link and the page's own button are left out.
  await expect(harbor.getByText("1 of 4")).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("share-image-viewer.png") })
  await harbor.getByRole("button", { name: "Next image" }).click()
  const hills = frame.getByRole("dialog", { name: "Hills" })
  await expect(hills.getByText("2 of 4")).toBeVisible()
  // Keys go to the viewer, not the page underneath.
  const before = await keys()
  await page.keyboard.press("ArrowLeft")
  await expect(frame.getByRole("dialog", { name: "Harbor" })).toBeVisible()
  // Tab goes round the viewer's buttons and never leaves it.
  const viewer = frame.getByRole("dialog", { name: "Harbor" })
  await expect(viewer.getByRole("button", { name: "Next image" })).toBeFocused()
  for (const name of ["Close", "Next image"]) {
    await page.keyboard.press("Tab")
    await expect(viewer.getByRole("button", { name })).toBeFocused()
  }
  await page.keyboard.press("Shift+Tab")
  await expect(viewer.getByRole("button", { name: "Close" })).toBeFocused()
  // A picture larger than the page zooms from the keyboard too.
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("ArrowRight")
  const map = frame.getByRole("dialog", { name: "Map" })
  await expect(map.getByText("3 of 4")).toBeVisible()
  await map.getByRole("button", { name: "Zoom in" }).focus()
  await page.keyboard.press("Enter")
  await expect(map.getByRole("button", { name: "Zoom out" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(frame.getByRole("dialog")).toHaveCount(0)
  expect(await keys()).toBe(before)

  // Pictures the page uses for something else keep their click.
  await frame.getByRole("img", { name: "Card" }).click()
  await expect(frame.locator("#status")).toHaveText("Card opened")
  await frame.getByRole("img", { name: "Linked" }).click()
  await frame.getByRole("img", { name: "Kept" }).click()
  await expect(frame.getByRole("dialog")).toHaveCount(0)
})

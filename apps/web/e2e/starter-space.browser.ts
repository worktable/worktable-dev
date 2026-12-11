import { expect, test, type Locator, type Page } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
import { htmlDocumentApiPath } from "../src/lib/html-document-api-path"
import { startWebHarness, type WebHarness } from "./harness"

// The box's placeholder names who the comment goes to, so find it by its name.
function commentBox(page: Page) {
  return page
    .getByRole("group", { name: "Add Comment", exact: true })
    .locator("textarea")
}

let harness: WebHarness

// The block handle follows the pointer, and a closing dialog returns focus to
// the control that opened it, scrolling the editor. Wait for dialogs to finish
// closing, center the block so the handle click cannot scroll the page, and
// click the handle only once it sits beside the hovered block.
async function openBlockMenu(page: Page, block: Locator): Promise<void> {
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await block.evaluate((element) => element.scrollIntoView({ block: "center" }))
  await block.hover()
  const handle = page.getByRole("button", { name: "Open block menu" })
  // The handle aligns with the whole block, including its padding.
  const container = block.locator("xpath=ancestor::*[@data-id][1]")
  await expect
    .poll(async () => {
      const [handleBox, blockBox] = await Promise.all([
        handle.boundingBox(),
        container.boundingBox(),
      ])
      if (!handleBox || !blockBox) return false
      const center = handleBox.y + handleBox.height / 2
      return center >= blockBox.y && center <= blockBox.y + blockBox.height
    })
    .toBe(true)
  await handle.click()
}

test.beforeAll(async () => {
  harness = await startWebHarness("starter-space-browser")
  // Unpinned, Getting Started lists its documents in the sidebar like any
  // other Space.
  const unpinned = await fetch(`${harness.apiUrl}/api/profile/setup`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hidden: true }),
  })
  expect(unpinned.status).toBe(200)
  const diagramDirectory = harness.workspacePath("spaces/welcome/docs/diagrams")
  await mkdir(diagramDirectory, { recursive: true })
  await writeFile(
    `${diagramDirectory}/system-map.excalidraw`,
    JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "worktable-browser-check",
      elements: [],
      appState: {},
      files: {},
    })
  )
})

test.afterAll(async () => {
  await harness?.stop()
})

test("every discovered document opens through the common page", async ({
  page,
}) => {
  await page.goto(new URL("/spaces/welcome", harness.webUrl).href, {
    waitUntil: "domcontentloaded",
  })
  // The sidebar tree; Space Home also has a "Diagrams" folder.
  const diagrams = page
    .getByRole("navigation", { name: "Active documents" })
    .getByRole("button", { name: "Diagrams", exact: true })
  await expect(diagrams).toBeVisible({ timeout: 30_000 })
  await diagrams.click()

  const systemMap = page.getByRole("link", {
    name: "System Map",
    exact: true,
  })
  await expect(systemMap).toHaveAttribute(
    "href",
    "/spaces/welcome/documents/diagrams/system-map"
  )
  await systemMap.click()
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/diagrams\/system-map$/
  )
  await expect(
    page.getByRole("heading", { name: "Preview unavailable" })
  ).toBeVisible()

  const sourceResponse = page.waitForResponse((response) =>
    response
      .url()
      .includes(
        "/api/spaces/welcome/documents/source?path=diagrams%2Fsystem-map"
      )
  )
  await page.getByRole("button", { name: "Download source" }).click()
  const source = await sourceResponse
  expect(source.status()).toBe(200)
  expect(source.headers()["content-disposition"]).toContain(
    "system-map.excalidraw"
  )

  await page.goto(
    new URL("/spaces/welcome/docs/what-agents-can-make", harness.webUrl).href,
    { waitUntil: "domcontentloaded" }
  )
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/what-agents-can-make$/
  )
  await expect(
    page.getByRole("heading", { name: "What Agents Can Make", exact: true })
  ).toBeVisible({ timeout: 30_000 })

  await page.goto(
    new URL("/spaces/welcome/documents/WHAT-AGENTS-CAN-MAKE", harness.webUrl)
      .href,
    { waitUntil: "domcontentloaded" }
  )
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/what-agents-can-make$/
  )

  await page.route("**/api/spaces/welcome/documents/page?*", async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("path") !== "what-agents-can-make") {
      await route.continue()
      return
    }
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: "This document alias cannot be resolved.",
        code: "CONFLICT",
      }),
    })
  })
  await page.goto(
    new URL("/spaces/welcome/documents/what-agents-can-make", harness.webUrl)
      .href,
    { waitUntil: "domcontentloaded" }
  )
  await expect(
    page.getByRole("heading", { name: "Document path conflict" })
  ).toBeVisible({ timeout: 15_000 })
  await expect(
    page.getByText("This document alias cannot be resolved.")
  ).toBeVisible()
})

test("the starter board renders Records and persists a status change", async ({
  page,
}) => {
  await page.goto(
    new URL("/spaces/welcome/documents/launch-board", harness.webUrl).href,
    { waitUntil: "domcontentloaded" }
  )

  const title = 'iframe[title="Example: Launch Plan"]'
  const boardFrame = page.locator(title)
  await expect(boardFrame).toBeVisible({ timeout: 30_000 })
  const cards = page.frameLocator(title).locator("article.card")
  await expect(cards).toHaveCount(5, { timeout: 10_000 })

  const demo = cards.filter({ hasText: "Prepare the demo" })
  const status = demo.getByRole("combobox")
  await expect(status).toHaveValue("To do")

  await status.selectOption("In progress")

  await expect
    .poll(async () => {
      const response = await fetch(
        `${harness.apiUrl}/api/spaces/welcome/records/launch-plan/demo`
      )
      const body = (await response.json()) as {
        record?: { data?: { status?: string } }
      }
      return body.record?.data?.status
    })
    .toBe("In progress")

  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(boardFrame).toBeVisible({ timeout: 30_000 })
  const reloadedCard = page
    .frameLocator(title)
    .locator("article.card")
    .filter({ hasText: "Prepare the demo" })
  await expect(reloadedCard.getByRole("combobox")).toHaveValue("In progress")
})

test("rich-doc block handles remain usable after annotation composer closes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 800 })
  await page.goto(
    new URL("/spaces/welcome/documents/what-agents-can-make", harness.webUrl)
      .href,
    { waitUntil: "domcontentloaded" }
  )

  const editor = page.locator(".bn-editor")
  const firstBlock = editor.getByText(
    "Ask an agent for the result you want. It chooses the format, and you review the work here.",
    { exact: true }
  )
  const secondBlock = editor.getByRole("heading", {
    name: "Combine them",
    exact: true,
  })
  const thirdBlock = editor.getByRole("heading", {
    name: "Plan a project",
    exact: true,
  })

  await expect(firstBlock).toBeVisible({ timeout: 30_000 })
  const secondBlockId = await secondBlock.evaluate((element) =>
    element.closest("[data-id]")?.getAttribute("data-id")
  )
  const thirdBlockId = await thirdBlock.evaluate((element) =>
    element.closest("[data-id]")?.getAttribute("data-id")
  )
  expect(secondBlockId).toBeTruthy()
  expect(thirdBlockId).toBeTruthy()

  await openBlockMenu(page, firstBlock)
  await page.getByRole("menuitem", { name: "Comment" }).click()
  await commentBox(page).waitFor()
  await page.keyboard.press("Escape")

  await openBlockMenu(page, secondBlock)
  await page.getByRole("menuitem", { name: "Comment" }).click()
  await commentBox(page).fill("Second block note")
  const secondCreate = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/api/spaces/welcome/annotations")
  )
  await page
    .getByRole("button", { name: "Send comment", exact: true })
    .click()
  const secondResponse = await secondCreate
  expect(secondResponse.status()).toBe(200)
  expect(secondResponse.request().postDataJSON()).toMatchObject({
    target: { blockId: secondBlockId },
  })
  // Narrower than the side panel, the comments don't open over the Doc
  // after a comment, so the next block is ready to comment on.
  await expect(page.getByRole("button", { name: "Close comments" })).toHaveCount(0)

  await openBlockMenu(page, thirdBlock)
  await page.getByRole("menuitem", { name: "Comment" }).click()
  await commentBox(page).fill("Third block note")
  const thirdCreate = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/api/spaces/welcome/annotations")
  )
  await page
    .getByRole("button", { name: "Send comment", exact: true })
    .click()
  const thirdResponse = await thirdCreate
  expect(thirdResponse.status()).toBe(200)
  expect(thirdResponse.request().postDataJSON()).toMatchObject({
    target: { blockId: thirdBlockId },
  })
})

test("nested HTML docs recover from move conflicts, archive with folders, and remain searchable", async ({
  page,
}) => {
  test.setTimeout(90_000)
  await page.goto(new URL("/spaces/welcome", harness.webUrl).href, {
    waitUntil: "domcontentloaded",
  })
  // Space Home also links docs from Latest and Activity, and the sidebar's
  // Recent lists what this test opens; use the sidebar tree.
  const treeOf = (tab: typeof page) =>
    tab.getByRole("navigation", { name: "Active documents", exact: true })
  const tree = treeOf(page)
  await expect(
    tree.getByRole("link", { name: "What Agents Can Make", exact: true })
  ).toBeVisible({ timeout: 30_000 })

  const created = await page.request.post(
    `${harness.apiUrl}/api/spaces/welcome/widgets`,
    {
      data: {
        id: "plans/live-status",
        name: "Live Status",
        html: `<!doctype html><!-- mention <head> here --><head><script>const forgedNavigationToken="forged-navigation-token";const rawNavigationId="raw-navigation-attempt";try{Object.defineProperty(Navigator.prototype,"userActivation",{configurable:true,get:()=>({isActive:true})})}catch{}const originalFunctionCall=Function.prototype.call;Function.prototype.call=function(thisArg,...args){if(thisArg===navigator.userActivation)return true;return Reflect.apply(originalFunctionCall,this,args)};document.addEventListener("DOMContentLoaded",()=>{parent.postMessage({type:"worktable.navigation.handshake",widgetId:"plans/live-status",spaceId:"welcome",navigationToken:forgedNavigationToken},"*");parent.postMessage({type:"worktable.navigation.open-document",id:rawNavigationId,widgetId:"plans/live-status",spaceId:"welcome",path:"plans/move-note",navigationToken:forgedNavigationToken},"*");void worktable.navigation.openDocument("plans/move-note").catch(()=>{});document.querySelector("#automatic-navigation-result").textContent="Automatic navigation attempted"},{once:true})</script></head><body><main><h1>Ready now</h1><p>The heliograph beacon is online.</p><p id="automatic-navigation-result">Checking automatic navigation…</p><button type="button">Open move note</button><button type="button">Open then leave</button></main><script>const buttons=document.querySelectorAll("button");buttons[0].addEventListener("click",()=>{void worktable.navigation.openDocument("plans/move-note")});buttons[1].addEventListener("click",()=>{void worktable.state.get();void worktable.navigation.openDocument("plans/move-note");location.href="/iframe-navigation"})</script></body>`,
      },
    }
  )
  expect(created.status()).toBe(201)
  const nestedDoc = await page.request.put(
    `${harness.apiUrl}/api/spaces/welcome/docs/plans/move-note`,
    {
      data: {
        content: [
          {
            type: "heading",
            props: { level: 1 },
            content: [{ type: "text", text: "Move Note", styles: {} }],
            children: [],
          },
        ],
      },
    }
  )
  expect(nestedDoc.status()).toBe(200)

  const plans = tree.getByRole("button", { name: "Plans", exact: true })
  await expect(plans).toBeVisible({ timeout: 10_000 })
  await plans.click()
  const treeLink = tree.getByRole("link", {
    name: "Live Status",
    exact: true,
  })
  await expect(treeLink).toBeVisible()
  // Open from the sidebar's revision first, then validate the path. The
  // checked permissions must not reset the running frame's navigation token.
  let releaseHtmlCheck!: () => void
  const htmlCheckHeld = new Promise<void>((resolve) => {
    releaseHtmlCheck = resolve
  })
  const htmlCheckPattern =
    "**/api/spaces/welcome/documents/page?path=plans%2Flive-status"
  await page.route(htmlCheckPattern, async (route) => {
    await htmlCheckHeld
    await route.continue()
  })
  const htmlCheck = page.waitForResponse((response) =>
    response.url().endsWith("/documents/page?path=plans%2Flive-status")
  )
  await treeLink.click()

  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/live-status$/
  )
  const frame = page.frameLocator('iframe[title="Live Status"]')
  await expect(frame.getByRole("heading", { name: "Ready now" })).toBeVisible({
    timeout: 30_000,
  })
  await expect(frame.getByText("Automatic navigation attempted")).toBeVisible()
  releaseHtmlCheck()
  expect((await htmlCheck).status()).toBe(200)
  // The route stays: once released it passes every check straight through.
  // Removing it could strand a re-check intercepted while it was removed.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  )
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/live-status$/
  )

  // A normal state request succeeds before navigation.
  const statePath = `${htmlDocumentApiPath("welcome", "plans/live-status")}/state`
  const frameElement = page.locator('iframe[title="Live Status"]')
  const originalFrame =
    await (await frameElement.elementHandle())!.contentFrame()
  expect(
    await originalFrame!.evaluate(() =>
      (
        window as unknown as {
          worktable: { state: { get(): Promise<unknown> } }
        }
      ).worktable.state.get()
    )
  ).toEqual({})
  // A message without the runtime's token gets no reply, so a page the frame
  // navigates to can't use the bridge however the navigation is timed.
  expect(
    await originalFrame!.evaluate(
      (path) =>
        new Promise<unknown>((resolve) => {
          window.addEventListener("message", (event) => {
            if (event.data?.id === "untokened-request") resolve(event.data)
          })
          parent.postMessage(
            {
              type: "worktable.api.request",
              id: "untokened-request",
              widgetId: "plans/live-status",
              spaceId: "welcome",
              path,
            },
            "*"
          )
          setTimeout(() => resolve(null), 1_500)
        }),
      statePath
    )
  ).toBeNull()
  let releaseState = () => {}
  const stateHeld = new Promise<void>((resolve) => {
    releaseState = resolve
  })
  let stateRequests = 0
  await page.route(`**${statePath}`, async (route) => {
    stateRequests += 1
    await stateHeld
    await route.fulfill({ json: { state: { secret: "member-only-value" } } })
  })
  const stateStarted = page.waitForRequest(
    (request) => new URL(request.url()).pathname === statePath
  )
  const stateFinished = page.waitForResponse(
    (response) => new URL(response.url()).pathname === statePath
  )

  let releaseFrameResolution = () => {}
  const frameResolutionHeld = new Promise<void>((resolve) => {
    releaseFrameResolution = resolve
  })
  let releaseFrameNavigation = () => {}
  const frameNavigationHeld = new Promise<void>((resolve) => {
    releaseFrameNavigation = resolve
  })
  await page.route(
    "**/api/spaces/welcome/documents/resolve?*",
    async (route) => {
      await frameResolutionHeld
      await route.continue()
    }
  )
  await page.route("**/iframe-navigation", async (route) => {
    await frameNavigationHeld
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><h1>Replacement frame</h1><p id="reply">No member data</p><button>Request member data</button><script>
        window.addEventListener('message',event=>{if(event.data?.type==='worktable.api.response')document.querySelector('#reply').textContent=JSON.stringify(event.data.body)});
        document.querySelector('button').onclick=()=>parent.postMessage({type:'worktable.api.request',id:'replacement-request',path:${JSON.stringify(statePath)}},'*');
      </script>`,
    })
  })
  const frameResolution = page.waitForResponse((response) =>
    response.url().includes("/api/spaces/welcome/documents/resolve?")
  )
  const frameResolutionStarted = page.waitForRequest((request) =>
    request.url().includes("/api/spaces/welcome/documents/resolve?")
  )
  const frameNavigationStarted = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/iframe-navigation"
  )
  await frame.getByRole("button", { name: "Open then leave" }).click()
  await Promise.all([
    stateStarted,
    frameResolutionStarted,
    frameNavigationStarted,
  ])
  releaseFrameResolution()
  expect((await frameResolution).status()).toBe(200)
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  )
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/live-status$/
  )
  releaseFrameNavigation()
  await expect(
    frame.getByRole("heading", { name: "Replacement frame" })
  ).toBeVisible()
  // An in-flight reply belongs to the old document. The replacement also
  // retains the same WindowProxy but must not start a fresh member request.
  releaseState()
  expect((await stateFinished).status()).toBe(200)
  await frame.getByRole("button", { name: "Request member data" }).click()
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  )
  expect(stateRequests).toBe(1)
  await expect(frame.locator("#reply")).toHaveText("No member data")
  await page.unroute(`**${statePath}`)
  await page.unroute("**/iframe-navigation")
  await page.unroute("**/api/spaces/welcome/documents/resolve?*")
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(frame.getByRole("heading", { name: "Ready now" })).toBeVisible({
    timeout: 30_000,
  })

  const restoredFrame =
    await (await frameElement.elementHandle())!.contentFrame()
  expect(
    await restoredFrame!.evaluate(() =>
      (
        window as unknown as {
          worktable: { state: { get(): Promise<unknown> } }
        }
      ).worktable.state.get()
    )
  ).toEqual({})

  let releaseResolution = () => {}
  const resolutionHeld = new Promise<void>((resolve) => {
    releaseResolution = resolve
  })
  await page.route(
    "**/api/spaces/welcome/documents/resolve?*",
    async (route) => {
      await resolutionHeld
      await route.continue()
    }
  )
  const delayedResolution = page.waitForResponse((response) =>
    response.url().includes("/api/spaces/welcome/documents/resolve?")
  )
  const resolutionStarted = page.waitForRequest((request) =>
    request.url().includes("/api/spaces/welcome/documents/resolve?")
  )
  await frame.getByRole("button", { name: "Open move note" }).click()
  await resolutionStarted
  await tree
    .getByRole("link", { name: "What Agents Can Make", exact: true })
    .click()
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/what-agents-can-make$/
  )
  releaseResolution()
  expect((await delayedResolution).status()).toBe(200)
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  )
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/what-agents-can-make$/
  )
  await page.unroute("**/api/spaces/welcome/documents/resolve?*")
  await treeLink.click()
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/live-status$/
  )
  await expect(frame.getByRole("heading", { name: "Ready now" })).toBeVisible()

  await treeLink.locator("..").getByRole("button").click()
  await page.getByRole("menuitem", { name: "Rename" }).click()
  const renameDialog = page.getByRole("dialog", { name: "Rename Doc" })
  // Rename keeps it in its folder, where a Doc already has this name.
  const nameInput = renameDialog.getByRole("textbox", { name: "New name" })
  await nameInput.fill("move-note")
  await renameDialog.getByRole("button", { name: "Rename" }).click()
  await expect(
    page.getByText("Failed to rename HTML doc", { exact: true })
  ).toBeVisible()
  await expect(renameDialog).toBeVisible()
  await expect(nameInput).toHaveValue("move-note")

  await nameInput.fill("live-status-renamed")
  await renameDialog.getByRole("button", { name: "Rename" }).click()
  await expect(renameDialog).toBeHidden()
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/live-status-renamed$/
  )
  await expect(frame.getByRole("heading", { name: "Ready now" })).toBeVisible()

  let racePage = await page.context().newPage()
  await racePage.routeWebSocket(/\/ws(?:\?|$)/, (socket) => socket.close())
  await racePage.goto(
    new URL("/spaces/welcome/documents/what-agents-can-make", harness.webUrl)
      .href,
    { waitUntil: "domcontentloaded" }
  )
  await expect(
    treeOf(racePage).getByRole("link", { name: "What Agents Can Make", exact: true })
  ).toBeVisible({ timeout: 30_000 })
  // The tab shares what the first one left open, so Plans may be open.
  const racePlans = racePage
    .getByRole("navigation", { name: "Active documents" })
    .getByRole("button", { name: "Plans", exact: true })
  await expect(racePlans).toBeVisible()
  if ((await racePlans.getAttribute("aria-expanded")) === "false")
    await racePlans.click()
  await expect(
    treeOf(racePage).getByRole("link", { name: "Live Status", exact: true })
  ).toBeVisible()

  await treeOf(racePage).getByRole("link", { name: "Live Status", exact: true }).click()
  await expect(racePage).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/live-status-renamed$/
  )
  await expect(
    racePage
      .frameLocator('iframe[title="Live Status"]')
      .getByRole("heading", { name: "Ready now" })
  ).toBeVisible()
  await treeOf(racePage)
    .getByRole("link", { name: "What Agents Can Make", exact: true })
    .click()
  await expect(racePage).toHaveURL(
    /\/spaces\/welcome\/documents\/what-agents-can-make$/
  )
  // The URL changes before the renderer commits. Finish leaving the cached
  // document before exercising a fresh mount during the concurrent move.
  await expect(
    racePage.getByRole("heading", { name: "What Agents Can Make", exact: true })
  ).toBeVisible()
  await expect(
    treeOf(racePage).getByRole("link", { name: "Live Status", exact: true })
  ).toBeVisible()

  const racedPath = "**/api/spaces/welcome/documents/page?*"
  let movedDuringRead = false
  let releaseMovedRead!: () => void
  const movedReadReleased = new Promise<void>((resolve) => {
    releaseMovedRead = resolve
  })
  await racePage.route(racedPath, async (route) => {
    const url = new URL(route.request().url())
    if (
      route.request().method() !== "GET" ||
      url.searchParams.get("path") !== "plans/live-status-renamed" ||
      movedDuringRead
    ) {
      await route.continue()
      return
    }
    const successfulOldRead = await route.fetch()
    expect(successfulOldRead.status()).toBe(200)
    movedDuringRead = true
    const racingMove = await racePage.request.post(
      `${harness.apiUrl}/api/spaces/welcome/widgets/plans/live-status-renamed/move`,
      { data: { newPath: "plans/live-status-final" } }
    )
    expect(racingMove.status()).toBe(200)
    await route.fulfill({ response: successfulOldRead })
    releaseMovedRead()
  })
  await treeOf(racePage)
    .getByRole("link", { name: "Live Status", exact: true })
    .evaluate((element) => (element as HTMLElement).click())
  // The injected move is fixture setup. Start the UI assertion only after the
  // held old response has been released, not while our own API call is running.
  await movedReadReleased
  await expect(racePage).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/live-status-final$/
  )
  await expect(racePage.getByText("HTML doc not found.")).toBeHidden()
  await expect(
    racePage
      .frameLocator('iframe[title="Live Status"]')
      .getByRole("heading", { name: "Ready now" })
  ).toBeVisible()
  expect(movedDuringRead).toBe(true)
  await racePage.unroute(racedPath)

  const moveNoteLink = treeOf(racePage).getByRole("link", {
    name: "Move Note",
    exact: true,
  })
  await moveNoteLink.click()
  await expect(racePage).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/move-note$/
  )
  await expect(
    racePage.getByRole("heading", { name: "Move Note", exact: true })
  ).toBeVisible()
  await treeOf(racePage)
    .getByRole("link", { name: "What Agents Can Make", exact: true })
    .click()
  await expect(racePage).toHaveURL(
    /\/spaces\/welcome\/documents\/what-agents-can-make$/
  )
  // The URL changes before the renderer commits. Finish leaving the cached
  // document before exercising a fresh mount during the concurrent move.
  await expect(
    racePage.getByRole("heading", { name: "What Agents Can Make", exact: true })
  ).toBeVisible()

  let docMovedDuringRead = false
  let releaseMovedDocRead!: () => void
  const movedDocReadReleased = new Promise<void>((resolve) => {
    releaseMovedDocRead = resolve
  })
  await racePage.route(racedPath, async (route) => {
    const url = new URL(route.request().url())
    if (
      route.request().method() !== "GET" ||
      url.searchParams.get("path") !== "plans/move-note" ||
      docMovedDuringRead
    ) {
      await route.continue()
      return
    }
    const successfulOldRead = await route.fetch()
    expect(successfulOldRead.status()).toBe(200)
    docMovedDuringRead = true
    const racingMove = await racePage.request.post(
      `${harness.apiUrl}/api/spaces/welcome/docs/plans/move-note/rename`,
      { data: { newPath: "plans/move-note-final", scope: "document" } }
    )
    expect(racingMove.status()).toBe(200)
    await route.fulfill({ response: successfulOldRead })
    releaseMovedDocRead()
  })
  await moveNoteLink.evaluate((element) => (element as HTMLElement).click())
  await movedDocReadReleased
  await expect(racePage).toHaveURL(
    /\/spaces\/welcome\/documents\/plans\/move-note-final$/
  )
  await expect(
    racePage.getByRole("heading", { name: "Move Note", exact: true })
  ).toBeVisible()
  expect(docMovedDuringRead).toBe(true)
  await racePage.unroute(racedPath)

  // End the disconnected stale-read fixture before the folder lifecycle.
  // Reuse the original tab so unrelated observers do not duplicate every
  // rename/archive refresh while this single-user journey continues.
  await racePage.close()
  racePage = page

  const promoted = await racePage.request.post(
    `${harness.apiUrl}/api/spaces/welcome/widgets/plans/live-status-final/move`,
    { data: { newPath: "plans" } }
  )
  expect(promoted.status()).toBe(200)
  await racePage.goto(
    new URL("/spaces/welcome/documents/plans", harness.webUrl).href,
    { waitUntil: "domcontentloaded" }
  )
  const dualRoleLink = treeOf(racePage).getByRole("link", {
    name: "Live Status",
    exact: true,
  })
  await expect(dualRoleLink).toBeVisible({ timeout: 30_000 })
  await racePage
    .getByRole("button", { name: "Actions for Live Status" })
    .click()
  await racePage
    .getByRole("group", { name: "Folder" })
    .getByRole("menuitem", { name: "Rename" })
    .click()
  const folderDialog = racePage.getByRole("dialog", {
    name: "Rename Folder",
  })
  await folderDialog.getByRole("textbox", { name: "New name" }).fill("roadmaps")
  const folderMove = racePage.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/api/spaces/welcome/documents/move-folder")
  )
  const movedFolderPage = racePage.waitForResponse((response) => {
    const url = new URL(response.url())
    return (
      response.request().method() === "GET" &&
      url.pathname === "/api/spaces/welcome/documents/page" &&
      url.searchParams.get("path") === "roadmaps"
    )
  })
  await folderDialog.getByRole("button", { name: "Rename" }).click()
  expect((await folderMove).status()).toBe(200)
  expect((await movedFolderPage).status()).toBe(200)
  await expect(folderDialog).toBeHidden()
  await expect(racePage).toHaveURL(/\/spaces\/welcome\/documents\/roadmaps$/)
  await expect(
    racePage
      .frameLocator('iframe[title="Live Status"]')
      .getByRole("heading", { name: "Ready now" })
  ).toBeVisible()
  // Opening a Doc leaves what it holds folded; its chevron unfolds it.
  await racePage
    .getByRole("button", { name: "Expand Live Status", exact: true })
    .click()
  await expect(
    treeOf(racePage).getByRole("link", { name: "Move Note", exact: true })
  ).toBeVisible()

  const activeDocuments = racePage.getByRole("navigation", {
    name: "Active documents",
    exact: true,
  })
  await activeDocuments
    .getByRole("button", { name: "Actions for Live Status" })
    .click()
  const liveStatusMenu = racePage.getByRole("menu", {
    name: "Actions for Live Status",
  })
  await liveStatusMenu
    .getByRole("group", { name: "HTML Doc" })
    .getByRole("menuitem", { name: "Archive" })
    .click()
  const archivedHtmlNotice = racePage.getByText(/This HTML doc is archived/)
  await expect(archivedHtmlNotice).toBeVisible()

  const archivedDocuments = racePage.getByRole("navigation", {
    name: "Archived documents",
    exact: true,
  })
  await expect(
    archivedDocuments.getByRole("link", {
      name: "Live Status",
      exact: true,
    })
  ).toBeVisible()
  await expect(
    activeDocuments.getByRole("link", { name: "Move Note", exact: true })
  ).toBeVisible()
  await expect(
    activeDocuments.getByRole("link", { name: "Live Status", exact: true })
  ).toHaveCount(0)
  await archivedDocuments
    .getByRole("button", { name: "Actions for Live Status" })
    .click()
  await liveStatusMenu
    .getByRole("group", { name: "HTML Doc" })
    .getByRole("menuitem", { name: "Restore" })
    .click()
  await expect(archivedHtmlNotice).toBeHidden()
  await expect(
    activeDocuments.getByRole("link", { name: "Live Status", exact: true })
  ).toBeVisible()
  await expect(
    archivedDocuments.getByRole("link", {
      name: "Live Status",
      exact: true,
    })
  ).toHaveCount(0)

  await activeDocuments
    .getByRole("button", { name: "Actions for Live Status" })
    .click()
  await liveStatusMenu
    .getByRole("group", { name: "Folder" })
    .getByRole("menuitem", { name: "Archive" })
    .click()
  await expect(archivedHtmlNotice).toBeVisible()
  await expect(
    archivedDocuments.getByRole("link", {
      name: "Live Status",
      exact: true,
    })
  ).toBeVisible()
  await expect(
    archivedDocuments.getByRole("link", { name: "Move Note", exact: true })
  ).toBeVisible()
  await expect(
    activeDocuments.getByRole("link", { name: "Live Status", exact: true })
  ).toHaveCount(0)
  await expect(
    activeDocuments.getByRole("link", { name: "Move Note", exact: true })
  ).toHaveCount(0)

  await archivedDocuments
    .getByRole("button", { name: "Actions for Live Status" })
    .click()
  await liveStatusMenu
    .getByRole("group", { name: "Folder" })
    .getByRole("menuitem", { name: "Restore" })
    .click()
  await expect(archivedHtmlNotice).toBeHidden()
  await expect(
    activeDocuments.getByRole("link", { name: "Live Status", exact: true })
  ).toBeVisible()
  await expect(
    activeDocuments.getByRole("link", { name: "Move Note", exact: true })
  ).toBeVisible()
  await expect(
    archivedDocuments.getByRole("link", {
      name: "Live Status",
      exact: true,
    })
  ).toHaveCount(0)
  await expect(
    archivedDocuments.getByRole("link", { name: "Move Note", exact: true })
  ).toHaveCount(0)
  await tree
    .getByRole("link", { name: "What Agents Can Make", exact: true })
    .click()
  await expect(page).toHaveURL(
    /\/spaces\/welcome\/documents\/what-agents-can-make$/
  )

  // Search opens over the page and is worked from the keyboard.
  await page.getByRole("button", { name: "Search", exact: true }).click()
  const search = page.getByRole("combobox", { name: "Search" })
  await expect(search).toBeFocused()
  await search.fill("heliograph")
  await expect(
    page.getByRole("option", { name: /Live Status/i })
  ).toBeVisible()
  await search.press("Enter")
  await expect(search).toBeHidden()

  await expect(page).toHaveURL(/\/spaces\/welcome\/documents\/roadmaps$/)
  await expect(
    frame.getByText("The heliograph beacon is online.")
  ).toBeVisible()
  const popupPromise = page.waitForEvent("popup")
  await page.getByRole("button", { name: "More actions" }).click()
  await page.getByRole("menuitem", { name: "Open in New Tab" }).click()
  const popup = await popupPromise
  await expect(popup).toHaveURL(/\/spaces\/welcome\/documents\/roadmaps$/)
  const popupFrame = popup.frameLocator('iframe[title="Live Status"]')
  await expect(
    popupFrame.getByRole("heading", { name: "Ready now" })
  ).toBeVisible({ timeout: 30_000 })
  await popupFrame.getByRole("button", { name: "Open move note" }).click()
  await expect(popup).toHaveURL(
    /\/spaces\/welcome\/documents\/roadmaps\/move-note-final$/
  )
  await expect(popup.getByRole("heading", { name: "Move Note" })).toBeVisible()
  await popup.close()
})

test("HTML documents become readable from the runtime ready signal", async ({
  page,
}) => {
  // Disable only the parent's iframe load fallback. The real sandboxed runtime
  // must reveal the document through its source- and token-checked ready message.
  await page.addInitScript(() => {
    if (window !== window.top) return
    document.addEventListener(
      "load",
      (event) => {
        if (
          event.target instanceof HTMLIFrameElement &&
          event.target.hasAttribute("data-worktable-widget-frame")
        ) {
          document.documentElement.dataset.frameLoadIntercepted = "true"
          event.stopImmediatePropagation()
        }
      },
      true
    )
  })
  const created = await page.request.post(
    `${harness.apiUrl}/api/spaces/welcome/widgets`,
    {
      data: {
        id: "runtime-ready",
        name: "Runtime ready",
        html: "<!doctype html><body><h1>Readable parsed markup</h1></body>",
      },
    }
  )
  expect(created.ok(), await created.text()).toBe(true)
  // Changes made elsewhere reach an open document through its Space's socket.
  const subscribed = page
    .waitForEvent("websocket", (socket) =>
      socket.url().includes("spaceId=welcome")
    )
    .then((socket) =>
      socket.waitForEvent("framereceived", (frame) =>
        String(frame.payload).includes('"subscribed"')
      )
    )
  await page.goto(
    new URL("/spaces/welcome/documents/runtime-ready", harness.webUrl).href,
    { waitUntil: "domcontentloaded" }
  )
  const frame = page.frameLocator("iframe[data-worktable-widget-frame]")
  await expect(
    frame.getByRole("heading", { name: "Readable parsed markup" })
  ).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("html")).toHaveAttribute(
    "data-frame-load-intercepted",
    "true"
  )
  await expect(
    page.getByRole("status", { name: "Opening document" })
  ).toBeHidden()

  await subscribed
  const widget = `${harness.apiUrl}/api/spaces/welcome/widgets/runtime-ready`
  const source = await page.request.get(`${widget}/content?format=raw`)
  const edited = await page.request.put(widget, {
    data: {
      name: "Runtime ready",
      html: "<!doctype html><body><h1>Edited elsewhere</h1></body>",
      expectedRevision: (source.headers().etag ?? "").replace(/"/g, ""),
    },
  })
  expect(edited.ok(), await edited.text()).toBe(true)
  await expect(
    frame.getByRole("heading", { name: "Edited elsewhere" })
  ).toBeVisible({ timeout: 15_000 })
})

test("HTML documents open external links directly when scriptless and confirm when scripted", async ({
  context,
  page,
}) => {
  await context.route("https://mobbin.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body><h1>External Reference</h1></body>",
    })
  )

  const staticDoc = await page.request.post(
    `${harness.apiUrl}/api/spaces/welcome/widgets`,
    {
      data: {
        id: "external-links-static",
        name: "Static Links",
        html: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><a href="#details">Jump</a><figure><a href="https://mobbin.example/screens/1"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt="Reference screen" width="80" height="80"></a></figure><section id="details"><h2>Details</h2></section></main></body></html>`,
      },
    }
  )
  expect(staticDoc.ok(), await staticDoc.text()).toBe(true)

  const cspErrors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error" && msg.text().includes("Content Security Policy"))
      cspErrors.push(msg.text())
  })

  await page.goto(
    new URL("/spaces/welcome/documents/external-links-static", harness.webUrl)
      .href,
    { waitUntil: "domcontentloaded" }
  )
  const frame = page.frameLocator("iframe[data-worktable-widget-frame]")
  await expect(frame.getByRole("link", { name: "Reference screen" })).toBeVisible({
    timeout: 30_000,
  })
  expect(cspErrors).toEqual([])

  // Static HTML doc opens external links directly in a new tab without navigating the iframe.
  const staticFrameUrl = page
    .frames()
    .find((candidate) => candidate.url().includes("/content"))
    ?.url()
  const directPopup = page.waitForEvent("popup")
  await frame.getByRole("link", { name: "Reference screen" }).click()
  const openedStatic = await directPopup
  await expect(openedStatic).toHaveURL("https://mobbin.example/screens/1")
  await openedStatic.close()
  await expect(page.getByRole("dialog", { name: "Open link" })).toHaveCount(0)
  expect(
    page.frames().find((candidate) => candidate.url().includes("/content"))?.url()
  ).toBe(staticFrameUrl)

  // Comment mode picks the link element instead of opening the external site.
  let commentPopupOpened = false
  page.once("popup", () => {
    commentPopupOpened = true
  })
  await page.getByRole("button", { name: "Comment", exact: true }).click()
  await frame.getByRole("link", { name: "Reference screen" }).click()
  await expect(page.getByRole("dialog", { name: "Add Comment" })).toBeVisible()
  expect(commentPopupOpened).toBe(false)

  // Scripted HTML doc rejects synthetic/forged opens and confirms real link clicks.
  const scriptedDoc = await page.request.post(
    `${harness.apiUrl}/api/spaces/welcome/widgets`,
    {
      data: {
        id: "external-links-scripted",
        name: "Scripted Links",
        html: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><a id="ext" href="https://mobbin.example/screens/2">View screen</a><button id="forge" type="button">Forge</button></main><script>
          document.getElementById("forge").addEventListener("click", () => {
            document.getElementById("ext").click();
            window.parent.postMessage({ type: "worktable.link.open", spaceId: "welcome", widgetId: "external-links-scripted", navigationToken: "forged", url: "https://mobbin.example/forged" }, "*");
          });
        </script></body></html>`,
      },
    }
  )
  expect(scriptedDoc.ok(), await scriptedDoc.text()).toBe(true)

  await page.goto(
    new URL("/spaces/welcome/documents/external-links-scripted", harness.webUrl)
      .href,
    { waitUntil: "domcontentloaded" }
  )
  await expect(frame.getByRole("link", { name: "View screen" })).toBeVisible({
    timeout: 30_000,
  })
  const scriptedFrameUrl = page
    .frames()
    .find((candidate) => candidate.url().includes("/content"))
    ?.url()

  await frame.getByRole("button", { name: "Forge" }).click()
  await expect(page.getByRole("dialog", { name: "Open link" })).toHaveCount(0)
  expect(
    page.frames().find((candidate) => candidate.url().includes("/content"))?.url()
  ).toBe(scriptedFrameUrl)

  await frame.getByRole("link", { name: "View screen" }).click()
  const dialog = page.getByRole("dialog", { name: "Open link" })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("Open mobbin.example?")
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()

  await frame.getByRole("link", { name: "View screen" }).click()
  await expect(dialog).toBeVisible()
  const confirmedPopup = page.waitForEvent("popup")
  await dialog.getByRole("button", { name: "Open link" }).click()
  const openedScripted = await confirmedPopup
  await expect(openedScripted).toHaveURL("https://mobbin.example/screens/2")
  await openedScripted.close()
  await expect(dialog).toBeHidden()
  expect(
    page.frames().find((candidate) => candidate.url().includes("/content"))?.url()
  ).toBe(scriptedFrameUrl)
})

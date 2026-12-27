import { expect, test } from "@playwright/test"
import { htmlDocumentApiPath } from "../src/lib/html-document-api-path"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness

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
})

test.afterAll(async () => {
  await harness?.stop()
})

test("a page that an HTML Doc's frame moves to can't use the member's access", async ({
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
})

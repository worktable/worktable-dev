import { readFile, writeFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness
let atlasToken: string

function appUrl(path = "/"): string {
  return new URL(path, harness.webUrl).href
}

async function pairOpenClaw(
  participantName: string,
  installationId: string
): Promise<string> {
  const created = await fetch(`${harness.apiUrl}/api/pairing`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      target: {
        kind: "agent-adapter",
        adapter: "openclaw",
        participantName,
      },
    }),
  })
  expect(created.status).toBe(201)
  const pairing = (await created.json()) as { code: string }
  const redeemed = await fetch(`${harness.apiUrl}/api/pairing/redeem`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: pairing.code,
      hostname: "browser-test",
      installationId,
    }),
  })
  expect(redeemed.status).toBe(200)
  const redemption = (await redeemed.json()) as { token: string }
  const completed = await fetch(`${harness.apiUrl}/api/pairing/complete`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${redemption.token}`,
    },
    body: JSON.stringify({ code: pairing.code }),
  })
  expect(completed.status).toBe(200)
  return redemption.token
}

async function chooseOption(
  page: Page,
  label: string,
  option: string
): Promise<void> {
  await page.getByRole("combobox", { name: label, exact: true }).click()
  await page.getByRole("option", { name: option, exact: true }).click()
}

async function postThreadMessage(
  threadId: string,
  body: string,
  idempotencyKey: string,
  options: { responseIdentityId?: string; inReplyTo?: string } = {}
): Promise<string> {
  const response = await fetch(
    `${harness.apiUrl}/api/threads/${threadId}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body,
        idempotencyKey,
        responseIdentityId: null,
        waitSeconds: 0,
        ...options,
      }),
    }
  )
  expect(response.ok).toBe(true)
  return ((await response.json()) as { messageId: string }).messageId
}

async function participantId(name: string): Promise<string> {
  const response = await fetch(`${harness.apiUrl}/api/threads/participants`)
  expect(response.ok).toBe(true)
  const { participants } = (await response.json()) as {
    participants: Array<{ id: string; name: string }>
  }
  const participant = participants.find((candidate) => candidate.name === name)
  expect(participant).toBeDefined()
  return participant!.id
}

async function createThread(
  to: string,
  body: string,
  idempotencyKey: string,
  options: { expectsReply?: boolean } = {}
): Promise<string> {
  const response = await fetch(`${harness.apiUrl}/api/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to,
      body,
      idempotencyKey,
      waitSeconds: 0,
      ...options,
    }),
  })
  expect(response.ok).toBe(true)
  return ((await response.json()) as { threadId: string }).threadId
}

async function requestOwnerResponse(
  threadId: string,
  responseIdentityId: string
): Promise<void> {
  const response = await fetch(
    `${harness.apiUrl}/api/threads/${threadId}/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${atlasToken}`,
      },
      body: JSON.stringify({
        body: "Please respond before sending that request.",
        idempotencyKey: "browser-owner-response-request",
        responseIdentityId,
        waitSeconds: 0,
      }),
    }
  )
  expect(response.ok).toBe(true)
}

async function addHumanThreadMember(threadId: string): Promise<void> {
  const threadPath = harness.workspacePath("threads", `${threadId}.json`)
  const thread = JSON.parse(await readFile(threadPath, "utf8")) as {
    members: Array<{
      id: string
      kind: "human" | "agent" | "system"
      name: string
      addedAt: string
    }>
    identities: Array<{
      id: string
      memberId: string
      name: string
      default: boolean
      status: "active" | "inactive"
      createdAt: string
      updatedAt: string
    }>
  }
  const now = new Date().toISOString()
  thread.members.push({
    id: "ptc_browser_maya01",
    kind: "human",
    name: "Maya",
    addedAt: now,
  })
  thread.identities.push({
    id: "idt_browser_maya01",
    memberId: "ptc_browser_maya01",
    name: "Maya",
    default: true,
    status: "active",
    createdAt: now,
    updatedAt: now,
  })
  await writeFile(threadPath, `${JSON.stringify(thread, null, 2)}\n`)
}

test.beforeAll(async () => {
  harness = await startWebHarness("threads-browser")
  atlasToken = await pairOpenClaw("Atlas", "oci_browser_threads_atlas")
  await pairOpenClaw("Finn", "oci_browser_threads_finn")
})

test.afterAll(async () => {
  await harness?.stop()
})

test("starts a thread without connected agents and recovers an unaddressed send", async ({ page }) => {
  const empty = await startWebHarness("threads-without-agents")
  try {
    const participants = await fetch(`${empty.apiUrl}/api/threads/participants`)
    expect((await participants.json()).participants).toEqual([])
    await page.route("**/api/threads/participants", (route) => route.fulfill({ status: 503, json: { error: "Participants temporarily unavailable" } }))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(new URL("/threads/", empty.webUrl).href)
    await page.getByRole("banner").getByRole("button", { name: "New thread", exact: true }).click()
    const composer = page.getByPlaceholder("Start a thread…")
    await expect(composer).toBeVisible()
    await expect(page.getByRole("combobox", { name: "Reply from" })).toContainText("No one")
    let dropCreateResponse = true
    await page.route("**/api/threads", async (route) => {
      if (route.request().method() === "POST" && dropCreateResponse) {
        dropCreateResponse = false
        expect(route.request().postDataJSON().to).toBeUndefined()
        await route.fetch()
        await route.abort("failed")
      } else {
        await route.continue()
      }
    })
    await composer.fill("Notes before connecting an agent")
    await page.getByRole("button", { name: "Send message" }).click()
    await expect(page.getByRole("alert")).toBeVisible()
    await page.getByRole("button", { name: "Try sending again" }).click()
    await expect(page).toHaveURL(/\/threads\/worktable\/thr_/)
    await page.unroute("**/api/threads/participants")
    await page.reload()
    await expect(page.getByLabel("Thread conversation", { exact: true }).getByText("Notes before connecting an agent", { exact: true })).toBeVisible()
    const listed = await fetch(`${empty.apiUrl}/api/threads`)
    const { threads } = await listed.json()
    expect(threads).toHaveLength(1)
    const stored = await fetch(`${empty.apiUrl}/api/threads/${threads[0].id}`)
    const saved = await stored.json()
    expect(saved.thread.members).toHaveLength(1)
    expect(saved.messages[0].responseRequest).toBeUndefined()
    expect(saved.activities).toEqual([])
  } finally {
    await empty.stop()
  }
})

test("starts with multiple mentions and a separately chosen responder", async ({ page }) => {
  await page.goto(appUrl("/threads/"))
  const composer = page.getByPlaceholder("Start a thread…")
  await composer.fill("@Fi")
  await page.getByRole("option", { name: "Finn", exact: true }).click()
  await composer.fill(`${await composer.inputValue()}and @At`)
  await page.getByRole("option", { name: "Atlas", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "Reply from" })).toContainText("No one")
  await chooseOption(page, "Reply from", "Atlas")
  const addressedComposer = page.getByPlaceholder("Message Atlas…")
  await addressedComposer.fill(`${await addressedComposer.inputValue()}review the plan.`)
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(page).toHaveURL(/\/threads\/worktable\/thr_/)
  const threadId = new URL(page.url()).pathname.split("/").at(-1)
  const stored = await fetch(`${harness.apiUrl}/api/threads/${threadId}`)
  const saved = await stored.json()
  const names = new Map(saved.thread.identities.map((identity: {id: string; name: string}) => [identity.id, identity.name]))
  expect(saved.messages[0].notifyIdentityIds.map((id: string) => names.get(id))).toEqual(["Finn"])
  expect(names.get(saved.messages[0].responseRequest.identityId)).toBe("Atlas")
  // A person's mention asks too: Atlas answers the assignment, Finn the mention.
  expect(saved.activities.map((activity: {identityId: string}) => names.get(activity.identityId)).sort()).toEqual(["Atlas", "Finn"])
})

test("recovers committed creation and direct replies after participant refresh failure", async ({
  page,
}) => {
  test.setTimeout(60_000)
  const consoleErrors: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text())
  })
  await page.goto(appUrl("/threads/"), { waitUntil: "domcontentloaded" })
  await expect(page.locator("body")).toHaveClass(/loaded/, { timeout: 30_000 })

  await expect(page.getByRole("combobox", { name: "Reply from" })).toContainText("No one")
  await chooseOption(page, "Reply from", "Atlas")
  let dropCreateResponse = true
  await page.route("**/api/threads", async (route) => {
    if (route.request().method() === "POST" && dropCreateResponse) {
      dropCreateResponse = false
      await route.fetch()
      await route.abort("failed")
      return
    }
    await route.continue()
  })
  await page
    .getByPlaceholder("Message Atlas…")
    .fill("A general Worktable thread")
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(page.getByRole("alert")).toBeVisible()
  // The route above deliberately aborts the committed response. Start the
  // clean-console proof after that expected browser network error.
  consoleErrors.length = 0
  await page.getByRole("button", { name: "Try sending again" }).click()
  await expect(page).toHaveURL(/\/threads\/worktable\/thr_/)
  await expect
    .poll(async () => {
      const response = await fetch(`${harness.apiUrl}/api/threads`)
      const payload = (await response.json()) as {
        threads: Array<{ lastMessage: { excerpt: string } }>
      }
      return payload.threads.filter(
        (thread) => thread.lastMessage.excerpt === "A general Worktable thread"
      ).length
    })
    .toBe(1)

  const threadId = new URL(page.url()).pathname.split("/").at(-1)!
  let releaseParticipants: (() => void) | undefined
  const participantsReady = new Promise<void>((resolve) => {
    releaseParticipants = resolve
  })
  let participantRouteMode: "hold" | "fail" | "pass" = "hold"
  let participantRequestCount = 0
  const composerGroup = page.getByRole("group", {
    name: "Write a message",
    exact: true,
  })
  // Its placeholder names who replies, which changes with who is here.
  const composer = composerGroup.locator("textarea")
  await expect(composer).toBeEnabled()
  await page.route("**/api/threads/participants", async (route) => {
    participantRequestCount += 1
    await participantsReady
    if (participantRouteMode === "fail") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Participants temporarily unavailable" }),
      })
      return
    }
    await route.continue()
  })
  const send = composerGroup.getByRole("button", { name: "Send message" })
  await composer.fill("A direct follow-up")
  await expect(send).toBeEnabled()
  await pairOpenClaw("Scout", "oci_browser_threads_scout")
  // While participants refresh, the box stays editable and sending waits.
  await expect(send).toBeDisabled()
  await expect(composer).toBeEnabled()
  participantRouteMode = "fail"
  releaseParticipants?.()
  await expect.poll(() => participantRequestCount).toBeGreaterThanOrEqual(2)
  await expect(send).toBeEnabled()
  await expect(
    composerGroup.getByRole("button", { name: /^Change / })
  ).toHaveCount(0)

  await send.click()
  await expect(page.getByRole("alert")).toBeVisible()
  await expect(composer).toHaveValue("A direct follow-up")
  const failedRefreshRequestCount = participantRequestCount
  participantRouteMode = "pass"
  await page.getByRole("button", { name: "Try sending again" }).click()
  await expect
    .poll(() => participantRequestCount)
    .toBeGreaterThan(failedRefreshRequestCount)
  await page.unroute("**/api/threads/participants")
  // The failed refreshes above deliberately produce browser network errors.
  // Start the clean-console proof after the successful submission refresh.
  consoleErrors.length = 0
  await expect
    .poll(async () => {
      const response = await fetch(`${harness.apiUrl}/api/threads/${threadId}`)
      const payload = (await response.json()) as {
        thread: {
          identities: Array<{ id: string; name: string }>
          messages: Array<{
            body: string
            responseRequest?: { identityId: string; status: string }
          }>
        }
      }
      const sent = payload.thread.messages.find(
        (candidate) => candidate.body === "A direct follow-up"
      )
      return {
        identityName: payload.thread.identities.find(
          (identity) => identity.id === sent?.responseRequest?.identityId
        )?.name,
        status: sent?.responseRequest?.status,
      }
    })
    .toEqual({ identityName: "Atlas", status: "open" })

  expect(consoleErrors).toEqual([])
})

test("mentions, response requests and live messages preserve the reader’s intent", async ({
  page,
}) => {
  // This journey starts from its own real thread. Creation and retry wiring are
  // owned above, so group interaction does not repeat that entire UI setup.
  const participantsResponse = await fetch(
    `${harness.apiUrl}/api/threads/participants`
  )
  expect(participantsResponse.ok).toBe(true)
  const { participants } = (await participantsResponse.json()) as {
    participants: Array<{ id: string; name: string }>
  }
  const atlas = participants.find((participant) => participant.name === "Atlas")
  expect(atlas).toBeDefined()
  const created = await fetch(`${harness.apiUrl}/api/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to: atlas!.id,
      body: "A group interaction thread",
      idempotencyKey: "browser-group-interaction",
      waitSeconds: 0,
    }),
  })
  expect(created.ok).toBe(true)
  const { threadId } = (await created.json()) as { threadId: string }
  const consoleErrors: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text())
  })
  await page.goto(appUrl(`/threads/worktable/${threadId}`), {
    waitUntil: "domcontentloaded",
  })
  await expect(page.locator("body")).toHaveClass(/loaded/, { timeout: 30_000 })
  const composerGroup = page.getByRole("group", {
    name: "Write a message",
    exact: true,
  })
  // Its placeholder names who replies, which changes with who is here.
  const composer = composerGroup.locator("textarea")
  await expect(composer).toBeEnabled()
  consoleErrors.length = 0

  await composer.fill("Please ask @Fi")
  await page.getByRole("option", { name: "Finn", exact: true }).click()
  await composer.fill(`${await composer.inputValue()} for a passive review.`)
  const target = composerGroup.getByRole("button", {
    name: "Change Finn",
    exact: true,
  })
  await expect(target).toBeVisible()
  await target.click()
  await page.getByRole("menuitemradio", { name: "Atlas", exact: true }).click()
  await expect(
    composerGroup.getByRole("button", { name: "Change Atlas", exact: true })
  ).toBeVisible()
  await composerGroup
    .getByRole("button", { name: "Change Atlas", exact: true })
    .click()
  await page.getByRole("menuitemradio", { name: "Finn", exact: true }).click()
  await composerGroup
    .getByRole("button", { name: "Clear Finn", exact: true })
    .click()
  await expect(
    composerGroup.getByRole("button", { name: /^Change / })
  ).toHaveCount(0)
  await page.getByRole("button", { name: "Send message" }).click()

  const message = page.locator('[data-slot="message"]').filter({
    hasText: "Please ask @Finn for a passive review.",
  })
  await expect(message).toBeVisible()
  await expect(composer).toHaveValue("")
  await expect
    .poll(async () => {
      const response = await fetch(`${harness.apiUrl}/api/threads/${threadId}`)
      const payload = (await response.json()) as {
        thread: {
          identities: Array<{ id: string; name: string }>
          messages: Array<{
            body: string
            notifyIdentityIds: string[]
            responseRequest?: { identityId: string; status: string }
          }>
        }
      }
      const sent = payload.thread.messages.find((candidate) =>
        candidate.body.includes("passive review")
      )
      const identityNames = new Map(
        payload.thread.identities.map((identity) => [
          identity.id,
          identity.name,
        ])
      )
      return {
        mentioned: sent?.notifyIdentityIds.map((id) => identityNames.get(id)),
        assigned: sent?.responseRequest
          ? identityNames.get(sent.responseRequest.identityId)
          : null,
      }
    })
    .toEqual({ mentioned: ["Finn"], assigned: null })

  await addHumanThreadMember(threadId)
  await expect
    .poll(async () => {
      const response = await fetch(`${harness.apiUrl}/api/threads/${threadId}`)
      const payload = (await response.json()) as {
        thread: { members: Array<{ name: string; kind: string }> }
      }
      return payload.thread.members.some(
        (member) => member.name === "Maya" && member.kind === "human"
      )
    })
    .toBe(true)

  await composer.fill("Please have @Ma")
  await page.getByRole("option", { name: "Maya", exact: true }).click()
  await composer.fill(`${await composer.inputValue()} review the launch plan.`)
  await expect(
    composerGroup.getByRole("button", { name: "Change Maya", exact: true })
  ).toBeVisible()
  const ownerIdentityId = await fetch(
    `${harness.apiUrl}/api/threads/${threadId}`
  )
    .then((response) => response.json())
    .then((payload: { viewerIdentityId: string }) => payload.viewerIdentityId)
  await requestOwnerResponse(threadId, ownerIdentityId)
  const responseRequest = page.locator('[data-slot="message"]').filter({
    hasText: "Please respond before sending that request.",
  })
  await expect(responseRequest).toBeVisible()
  await responseRequest.hover()
  await responseRequest
    .getByRole("button", { name: "Respond", exact: true })
    .click()
  await expect(
    composerGroup.getByRole("button", { name: "Change Maya", exact: true })
  ).toHaveCount(0)
  await page.getByRole("button", { name: "Send message" }).click()
  await expect
    .poll(async () => {
      const response = await fetch(`${harness.apiUrl}/api/threads/${threadId}`)
      const payload = (await response.json()) as {
        thread: {
          identities: Array<{ id: string; name: string }>
          messages: Array<{
            body: string
            notifyIdentityIds: string[]
            responseRequest?: { identityId: string; status: string }
          }>
        }
      }
      const sent = payload.thread.messages.find((candidate) =>
        candidate.body.includes("review the launch plan")
      )
      const identityName = payload.thread.identities.find(
        (identity) => identity.id === sent?.responseRequest?.identityId
      )?.name
      return {
        mentioned: sent?.notifyIdentityIds.map(
          (id) =>
            payload.thread.identities.find((identity) => identity.id === id)
              ?.name
        ),
        assigned: identityName
          ? { identityName, status: sent?.responseRequest?.status }
          : null,
      }
    })
    .toEqual({ mentioned: ["Maya"], assigned: null })

  await message.hover()
  await message.getByRole("button", { name: "Reply", exact: true }).click()
  await composerGroup
    .getByRole("button", { name: "Remove reply", exact: true })
    .click()

  await message.hover()
  await message.getByRole("button", { name: "Assign", exact: true }).click()
  await page.getByRole("menuitemradio", { name: "Finn", exact: true }).click()
  await expect(
    message.getByRole("button", { name: "Assigned to Finn", exact: true })
  ).toBeVisible()
  await expect(message.getByText("@Finn", { exact: true })).toBeVisible()

  await expect
    .poll(async () => {
      const response = await fetch(`${harness.apiUrl}/api/threads/${threadId}`)
      const payload = (await response.json()) as {
        thread: {
          identities: Array<{ id: string; name: string }>
          messages: Array<{
            body: string
            notifyIdentityIds: string[]
            responseRequest?: { identityId: string; status: string }
          }>
        }
      }
      const sent = payload.thread.messages.find((candidate) =>
        candidate.body.includes("passive review")
      )
      const identityNames = new Map(
        payload.thread.identities.map((identity) => [
          identity.id,
          identity.name,
        ])
      )
      return {
        mentioned: sent?.notifyIdentityIds.map((id) => identityNames.get(id)),
        assigned: sent?.responseRequest
          ? {
              name: identityNames.get(sent.responseRequest.identityId),
              status: sent.responseRequest.status,
            }
          : null,
      }
    })
    .toEqual({ mentioned: [], assigned: { name: "Finn", status: "open" } })

  for (let index = 1; index <= 6; index += 1) {
    await postThreadMessage(
      threadId,
      `Long conversation message ${index}. ${"This keeps enough realistic context in view to exercise transcript scrolling without coupling the test to presentation details. ".repeat(4)}`,
      `browser-scroll-context-${index}`
    )
  }
  await expect(
    page.getByText(/Long conversation message 6\./).last()
  ).toBeVisible({ timeout: 10_000 })

  const viewport = page.locator('[data-slot="message-scroller-viewport"]')
  await viewport.hover()
  await page.mouse.wheel(0, -10_000)
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollTop))
    .toBeLessThan(20)

  await postThreadMessage(
    threadId,
    "An incoming message while the reader is above the live edge.",
    "browser-preserve-reading-position"
  )
  await expect(
    page.getByRole("button", { name: "Jump to latest", exact: true })
  ).toBeVisible({ timeout: 10_000 })
  expect(await viewport.evaluate((element) => element.scrollTop)).toBeLessThan(
    20
  )
  await page
    .getByRole("button", { name: "Jump to latest", exact: true })
    .click()
  await expect(
    page
      .getByLabel("Thread conversation")
      .getByText(
        "An incoming message while the reader is above the live edge.",
        { exact: true }
      )
  ).toBeVisible()

  expect(consoleErrors).toEqual([])
})

test("long conversations open at the open request and keep every earlier message reachable in order", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const filler =
    "Each message carries a few lines of context so the conversation runs well past one screen. ".repeat(
      2
    )
  const threadId = await createThread(
    await participantId("Atlas"),
    `Long thread message 1. ${filler}`,
    "browser-long-thread",
    { expectsReply: false }
  )
  const { thread } = (await fetch(
    `${harness.apiUrl}/api/threads/${threadId}`
  ).then((response) => response.json())) as {
    thread: {
      messages: Array<{ id: string }>
      identities: Array<{ id: string; name: string }>
    }
  }
  const firstId = thread.messages[0]!.id
  const atlasIdentity = thread.identities.find(
    (identity) => identity.name === "Atlas"
  )!.id
  const messageIds = [firstId]
  for (let index = 2; index <= 60; index += 1) {
    messageIds.push(
      await postThreadMessage(
        threadId,
        `Long thread message ${index}. ${filler}`,
        `browser-long-thread-${index}`,
        // Half way through, the owner asks Atlas for a reply.
        index === 31 ? { responseIdentityId: atlasIdentity } : {}
      )
    )
  }
  messageIds.push(
    await postThreadMessage(
      threadId,
      "Back to where this started.",
      "browser-long-thread-reply",
      { inReplyTo: firstId }
    )
  )

  await page.goto(appUrl(`/threads/worktable/${threadId}`), {
    waitUntil: "domcontentloaded",
  })
  await expect(page.locator("body")).toHaveClass(/loaded/, { timeout: 30_000 })
  const conversation = page.getByRole("region", {
    name: "Thread conversation",
  })
  const message = (index: number) =>
    page.locator(`[id="thread-message-${messageIds[index - 1]}"]`)

  // The thread opens at its last request for a reply, which has more than a
  // screen of messages after it.
  await expect(message(31)).toBeInViewport()

  // Scrolling up reaches the first message, and every message is in order.
  await conversation.hover()
  await expect(async () => {
    await page.mouse.wheel(0, -4_000)
    await expect(message(1)).toBeInViewport({ timeout: 500 })
  }).toPass({ timeout: 20_000 })
  expect(
    await conversation
      .locator("[data-message-id]")
      .evaluateAll((items) =>
        items.map((item) => (item as HTMLElement).dataset["messageId"])
      )
  ).toEqual(messageIds)

  // Opened again, the reply jumps to the message it answers.
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(message(31)).toBeInViewport({ timeout: 30_000 })
  await conversation
    .getByRole("button", { name: /^Replying to You: Long thread message 1\./ })
    .click()
  await expect(message(1)).toBeInViewport()

  // At the live edge, a new message comes into view.
  await page
    .getByRole("button", { name: "Jump to latest", exact: true })
    .click()
  await expect(message(61)).toBeInViewport()
  await postThreadMessage(
    threadId,
    "A newer message arrives at the live edge.",
    "browser-long-thread-live"
  )
  await expect(
    conversation.getByText("A newer message arrives at the live edge.", {
      exact: true,
    })
  ).toBeInViewport({ timeout: 10_000 })
})

test("a long thread list keeps its order and place when a thread opens", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const atlas = await participantId("Atlas")
  for (let index = 1; index <= 80; index += 1) {
    const title = `List thread ${String(index).padStart(3, "0")}`
    await createThread(atlas, title, `browser-list-thread-${index}`)
  }

  await page.goto(appUrl("/threads"), { waitUntil: "domcontentloaded" })
  await expect(page.locator("body")).toHaveClass(/loaded/, { timeout: 30_000 })
  const list = page.getByRole("navigation", { name: "Threads" })
  const oldest = list.getByRole("link", { name: /List thread 001/ })
  await list.hover()
  await expect(async () => {
    await page.mouse.wheel(0, 4_000)
    await expect(oldest).toBeInViewport({ timeout: 500 })
  }).toPass({ timeout: 20_000 })

  // Recreated rows keep their height while scrolling back through the list.
  // In particular, timestamps must not briefly grow from one line to two.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 915 })
    const changedRows = await list.evaluate(async (nav) => {
      const scroller = nav.parentElement!
      const firstRow = nav.querySelector<HTMLElement>("[data-index]")!
      const rowHeight = firstRow.getBoundingClientRect().height
      const changes: number[] = []
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (!nav.contains(entry.target)) continue
          if (
            Math.abs(entry.target.getBoundingClientRect().height - rowHeight) >
            1
          ) {
            changes.push(Number((entry.target as HTMLElement).dataset.index))
          }
        }
      })
      const observeRows = () => {
        for (const row of nav.querySelectorAll("[data-index]")) {
          observer.observe(row)
        }
      }
      const mutations = new MutationObserver(observeRows)
      mutations.observe(nav, { childList: true, subtree: true })
      observeRows()
      try {
        scroller.scrollTop = scroller.scrollHeight
        while (scroller.scrollTop > 0) {
          scroller.scrollTop = Math.max(0, scroller.scrollTop - 350)
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve())
          )
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve())
          )
        }
        return changes
      } finally {
        observer.disconnect()
        mutations.disconnect()
      }
    })
    expect(changedRows).toEqual([])
  }
  await page.setViewportSize({ width: 1280, height: 915 })
  await expect(async () => {
    await page.mouse.wheel(0, 4_000)
    await expect(oldest).toBeInViewport({ timeout: 500 })
  }).toPass({ timeout: 20_000 })

  // Newer threads stay above older ones.
  const shown = (await list.getByRole("listitem").allTextContents())
    .map((text) => text.match(/List thread (\d{3})/)?.[1])
    .filter((number): number is string => number !== undefined)
    .map(Number)
  expect(shown.length).toBeGreaterThan(3)
  expect(shown).toEqual([...shown].sort((left, right) => right - left))

  await oldest.click()
  await expect(
    page
      .getByRole("region", { name: "Thread conversation" })
      .getByText("List thread 001", { exact: true })
  ).toBeVisible()
  await expect(oldest).toHaveAttribute("aria-current", "page")
  await expect(oldest).toBeInViewport()

  // Tab moves from a row to the row below it.
  await list.getByRole("link", { name: /List thread 002/ }).focus()
  await page.keyboard.press("Tab")
  await expect(oldest).toBeFocused()

  // On a phone the open thread replaces the list; going back returns to the
  // same place in it.
  await page.setViewportSize({ width: 412, height: 915 })
  await expect(list).toBeHidden()
  await page
    .getByRole("banner")
    .getByRole("button", { name: "List thread 001", exact: true })
    .click()
  await page
    .getByRole("dialog", { name: "Page", exact: true })
    .getByRole("link", { name: "Threads", exact: true })
    .click()
  await expect(oldest).toBeInViewport()
})

test("searches one thread and sends comments on different passages in a single reply", async ({
  page,
}) => {
  const id = await createThread(
    "Atlas",
    "Boarding begins at noon.",
    "boarding-review"
  )
  const second = await postThreadMessage(
    id,
    "Check the boarding gate upstairs.",
    "boarding-gate"
  )
  await page.goto(appUrl("/threads/worktable/" + id))
  const transcript = page.getByRole("region", { name: "Thread conversation" })
  await expect(transcript.getByText("Boarding begins at noon.")).toBeVisible({
    timeout: 20_000,
  })
  await page.keyboard.press("Control+k")
  await page.getByRole("combobox", { name: "Search" }).fill("boarding")
  const results = page
    .getByRole("listbox", { name: "Results" })
    .getByRole("option")
  await expect(results).toHaveCount(2)
  await results.filter({ hasText: "upstairs" }).click()
  await expect(page).toHaveURL(new RegExp("message=" + second))
  for (const [index, phrase, note] of [
    [1, "noon", "Try 11 instead"],
    [2, "upstairs", "Use the ramp"],
  ] as const) {
    await transcript.getByText(phrase).evaluate((root, text) => {
      const node = root.firstChild!
      const start = node.textContent!.indexOf(text)
      window
        .getSelection()!
        .setBaseAndExtent(node, start, node, start + text.length)
    }, phrase)
    await page.getByRole("button", { name: "Add comment", exact: true }).click()
    await page.getByLabel("Comment " + index, { exact: true }).fill(note)
    await page.getByRole("button", { name: "Done", exact: true }).click()
    await expect(page.getByRole("dialog")).toBeHidden()
  }
  await page.reload()
  const review = page.getByRole("button", { name: "2 comments Review" })
  await review.click()
  await expect(page.getByLabel("Comment 1", { exact: true })).toHaveValue(
    "Try 11 instead"
  )
  await page.getByRole("button", { name: "Done", exact: true }).click()
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(review).toBeHidden()
  await expect(transcript.getByText("Use the ramp")).toBeVisible()
  const { messages } = await (
    await page.request.get(harness.apiUrl + "/api/threads/" + id)
  ).json()
  expect(messages).toHaveLength(3)
  expect(messages[2].body).toContain("> noon")
  expect(messages[2].body).toContain("> upstairs")
  expect(messages[2].body).toContain(second)

  // Even a short passage starts below its source, aligned to the same edge.
  await page.setViewportSize({ width: 390, height: 844 })
  const quote = transcript.locator("blockquote").filter({ hasText: "noon" })
  const source = quote.getByRole("button")
  const passage = quote.getByText("noon", { exact: true })
  await expect(passage).toBeVisible()
  const header = (await source.boundingBox())!
  const text = (await passage.boundingBox())!
  expect(text.y).toBeGreaterThanOrEqual(header.y + header.height - 1)
  expect(text.x).toBeCloseTo(header.x, 0)
  await source.click()
  await expect(page).toHaveURL(new RegExp("message=" + messages[0].id))
})

test("links a Doc without asking an agent and opens an attached picture and diagram", async ({
  page,
}) => {
  const headers = { "Content-Type": "application/json" }
  const space = await fetch(harness.apiUrl + "/api/spaces", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Review" }),
  })
  expect(space.ok).toBe(true)
  const doc = await fetch(
    harness.apiUrl + "/api/spaces/review/docs/atlas-plan",
    {
      method: "PUT",
      headers,
      body: JSON.stringify({
        content: [
          {
            type: "heading",
            props: { level: 1 },
            content: [{ type: "text", text: "Atlas plan", styles: {} }],
          },
        ],
      }),
    }
  )
  expect(doc.ok).toBe(true)
  await page.goto(appUrl("/threads/"))
  const composer = page.getByPlaceholder("Start a thread…")
  await composer.fill("Review @At")
  await expect(
    page.getByRole("option", { name: "Atlas", exact: true })
  ).toBeVisible()
  await page.getByRole("option", { name: /Atlas plan/i }).click()
  await expect(composer).toHaveValue(/Atlas plan/)
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL9WQAAAABJRU5ErkJggg==",
    "base64"
  )
  // A thumbnail can be clicked before the floating controls have loaded.
  const controls = Promise.withResolvers<void>()
  await page.route(
    "**/thread-message-blocks.tsx*",
    async (route) => {
      await controls.promise
      await route.continue()
    },
    { times: 1 }
  )
  const dialog = page.getByRole("dialog")
  try {
    await page.locator("[data-composer-layout] input[type=file]").setInputFiles({
      name: "Screenshot @Atlas.png",
      mimeType: "image/png",
      buffer: png,
    })
    await page.getByRole("img", { name: "Screenshot @Atlas.png" }).click()
  } finally {
    controls.resolve()
  }
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(page).toHaveURL(/\/threads\/worktable\/thr_/)
  const threadId = new URL(page.url()).pathname.split("/").at(-1)!
  const stored = await (
    await fetch(harness.apiUrl + "/api/threads/" + threadId)
  ).json()
  expect(stored.messages[0].notifyIdentityIds).toEqual([])
  expect(stored.activities).toEqual([])
  const picture = page.getByRole("img", { name: "Screenshot @Atlas.png" })
  await expect(picture).toBeVisible()
  expect(
    await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)
  ).toBe(1)
  const link = page.getByRole("link", { name: "Atlas plan", exact: true })
  await expect(link).toBeVisible()
  const target = await page.request.get(
    await link.evaluate((a: HTMLAnchorElement) => a.href)
  )
  expect(target.url()).toContain("/spaces/review/documents/atlas-plan")
  await page.getByRole("button", { name: "Save to Space" }).click()
  await page.getByRole("menuitem", { name: "Review" }).click()
  await expect(page.getByText("Saved Screenshot @Atlas.png")).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  const reply = page.locator("[data-composer-layout] textarea")
  const add = page.getByRole("button", { name: "Add to message" })
  const controlsBelow = async () => {
    const box = (await reply.boundingBox())!
    return (await add.boundingBox())!.y >= box.y + box.height - 1
  }
  await reply.fill("short")
  await expect.poll(controlsBelow).toBe(false)
  await reply.fill("This message should wrap onto several lines. ".repeat(3))
  await expect.poll(controlsBelow).toBe(true)
  await reply.fill("")
  await expect.poll(controlsBelow).toBe(false)
  await add.click()
  await page.getByRole("menuitem", { name: "Link a Doc or file" }).click()
  await expect(page.getByRole("option", { name: /Atlas plan/i })).toBeVisible()
  await expect(
    page.getByRole("option", { name: "Atlas", exact: true })
  ).toHaveCount(0)
  await reply.press("Escape")
  await expect(reply).toHaveValue("")
  const notesUpload = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/uploads?name=notes.txt")
  )
  await reply.evaluate((box) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(
      new File(["File-only reply"], "notes.txt", { type: "text/plain" })
    )
    clipboardData.items.add(
      new File(["Day,Seats\nSaturday,99\nSunday,102"], "sailings.csv", {
        type: "text/csv",
      })
    )
    box.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      })
    )
  })
  await page.getByRole("button", { name: "notes.txt", exact: true }).click()
  await expect(dialog.getByText("File-only reply")).toBeVisible()
  await page.keyboard.press("Escape")
  // Expire just the text file. Retrying it must preserve the staged CSV.
  const { id } = await (await notesUpload).json()
  const removed = await fetch(harness.apiUrl + "/api/threads/uploads/" + id, {
    method: "DELETE",
  })
  expect(removed.ok).toBe(true)
  await page.getByRole("button", { name: "Send message" }).click()
  await page.getByRole("button", { name: "Retry upload" }).click()
  await page.getByRole("button", { name: "Send message" }).click()
  const conversation = page.getByRole("region", { name: "Thread conversation" })
  await conversation
    .getByRole("button", { name: "sailings.csv", exact: true })
    .click()
  await dialog.getByRole("textbox", { name: "Search rows" }).fill("Sunday")
  await expect(dialog.getByText("1 of 2 rows")).toBeVisible()
  await page.keyboard.press("Escape")
  const download = page.getByRole("button", { name: "Download notes.txt" })
  await expect(download).toBeVisible()
  const result = await page.request.get(
    await download.evaluate((a: HTMLAnchorElement) => a.href)
  )
  expect(await result.text()).toBe("File-only reply")
  await postThreadMessage(
    threadId,
    [
      "```mermaid",
      "graph LR",
      "A-->B",
      "```",
      "",
      "| Metric | First | Second | Third | Fourth | Fifth |",
      "| --- | --- | --- | --- | --- | --- |",
      "| Throughput | 10000 | 15000 | 20000 | 25000 | 30000 |",
      "",
      "```text",
      "word ".repeat(50),
      "```",
      "",
      "```mmd",
      "invalid chart",
      "```",
    ].join("\n"),
    "diagram-reply"
  )
  await expect(page.locator("[data-mermaid-open] svg")).toBeVisible({
    timeout: 15000,
  })
  await page.locator("[data-mermaid-open]").click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByText("Diagram could not be rendered")).toBeVisible()
  await expect(page.getByRole("button", { name: "Expand table" })).toBeVisible()
  await page.getByRole("button", { name: "Expand table" }).click()
  await expect(page.getByRole("dialog").getByText("Throughput")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()

  const code = page.locator(".worktable-code pre").filter({ hasText: "word" })
  const overflows = () =>
    code.evaluate((e) => e.scrollWidth > e.clientWidth + 1)
  expect(await overflows()).toBe(true)
  await page.getByRole("button", { name: "Wrap lines" }).first().click()
  await expect.poll(overflows).toBe(false)

  await page
    .getByRole("banner")
    .getByRole("button", { name: stored.thread.title, exact: true })
    .click()
  await page.getByText("Thread Info", { exact: true }).click()
  await page.getByRole("button", { name: "Shared files" }).click()
  await expect(dialog.getByRole("link", { name: "Atlas plan" })).toBeVisible()
  await expect(
    dialog.getByRole("button", { name: "notes.txt", exact: true })
  ).toBeVisible()
  await dialog
    .getByRole("button", {
      name: "Go to message sharing Screenshot @Atlas.png",
    })
    .click()
  await expect(page).toHaveURL(new RegExp("message=" + stored.messages[0].id))
  await expect(dialog).toBeHidden()

  // Opening a missing Doc keeps the reader and the draft in this thread.
  const archive = (action: "archive" | "restore") =>
    fetch(harness.apiUrl + "/api/spaces/review/documents/" + action, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "atlas-plan" }),
    })
  await reply.fill("Still writing")
  expect((await archive("archive")).ok).toBe(true)
  await link.click()
  await expect(page.getByText(/Couldn’t open this Doc/)).toBeVisible()
  await expect(reply).toHaveValue("Still writing")
  expect((await archive("restore")).ok).toBe(true)
  await link.click()
  await expect(page).toHaveURL(/\/spaces\/review\/documents\/atlas-plan/)
})

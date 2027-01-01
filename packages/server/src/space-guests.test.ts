import { afterEach, beforeEach, expect, it } from "bun:test"
import {
  HOSTED_OAUTH_SCOPES,
  LINKED_ASSERTION_HEADER,
  LINKED_ASSERTION_ISSUER,
  LINKED_ASSERTION_TTL_SECONDS,
  LINKED_ASSERTION_TYPE,
  SPACE_GUESTS_PATH,
  SPACE_INVITES_PATH,
  type LinkedRequestGrant,
} from "@worktable/hosted-contract"
import { SignJWT } from "jose"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import { createLinkedIngress } from "./linked-ingress.ts"
import { resetPanelBuildForTests } from "./mcp/panel/page.ts"
import { endPanelSessions } from "./mcp/panel/sockets.ts"
import { resolveParticipant } from "./participant-store.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import {
  guestsIn,
  openShare,
  setGuestStatus,
  startShare,
  stopShare,
  updateShare,
  type SpaceShare,
} from "./space-share-store.ts"
import { createManualDocCheckpoint, docExists, listDocVersions, readDoc, writeDoc, writeSpace } from "./store.ts"
import { runWithTeamIdentity } from "./team-policy.ts"
import { createAnnotation, listAnnotations, replyAnnotation } from "./annotation-store.ts"
import { listPending } from "./pending.ts"
import { pendingFor } from "./pending-list.ts"
import { changeThreadAgentReplies, claimNextDelivery, listThreadParticipants, postThreadMessage } from "./thread-service.ts"
import { defaultConversationIdentityId } from "@worktable/types"
import { createRecord, readRecord, writeRecordCollectionSchema } from "./record-store.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import { readThread } from "./thread-store.ts"
import { createToken, verifyToken } from "./token-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
  writeWorkspaceManifest,
} from "./workspace.ts"
import { drainWorkspaceChanges } from "./workspace-events.ts"
import { resetWorkspaceRequestLifecycleForTests } from "./workspace-request-lifecycle.ts"

// Someone a Space is shared with, and their agents, as Cloud sends them over
// Link. Everything outside the Space carries PRIVATE, so one look at all a
// guest is answered shows whether any of it got out.

const PRIVATE = "PRIVATE"
const ANA = { subject: "user_ana", name: "Ana Costa", email: "ana@example.test" }
const BEN = { subject: "user_ben", name: "Ben Ito" }
const key = crypto.getRandomValues(new Uint8Array(32))

let root: string
let ingress: Awaited<ReturnType<typeof createLinkedIngress>>
let server: ReturnType<typeof Bun.serve>
let share: SpaceShare

async function space(id: string, name: string) {
  const now = new Date().toISOString()
  await writeSpace({ type: "worktable.space", version: 1, id, name, createdAt: now, updatedAt: now, createdBy: "test", settings: {} })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-space-guests-"))
  setWorkspaceRootOverride(join(root, "workspace"))
  setAppDirOverride(join(root, "app"))
  writeWorkspaceManifest({ ...ensureWorkspaceManifest(), name: `${PRIVATE} Worktable` })
  await mkdir(join(root, "panel", "modules"), { recursive: true })
  await writeFile(join(root, "panel", "manifest.json"), JSON.stringify({ build: "b1", entry: "main.js", css: "main.css", modules: { "main.js": [] } }))
  await writeFile(join(root, "panel", "main.css"), "")
  await writeFile(join(root, "panel", "modules", "main.js"), "")
  process.env["WORKTABLE_PANEL_DIR"] = join(root, "panel")
  process.env["WORKTABLE_MCP_PREVIEW"] = "1"
  resetPanelBuildForTests()
  resetWorkspaceRequestLifecycleForTests()
  invalidateSearchIndex()
  await space("house", "House")
  await space("money", `${PRIVATE} Money`)
  // Taken out of the Doc before the Space was shared.
  await writeDoc("house", "boiler", `# Boiler\n\n${PRIVATE} quote.`, { managedIdentity: true })
  await createManualDocCheckpoint("house", "boiler")
  await writeDoc("house", "boiler", "# Boiler\n\nThe pilot light is out. See [taxes](/spaces/money/documents/taxes).")
  await writeDoc("money", "taxes", `# ${PRIVATE} taxes\n\nThe boiler cost ${PRIVATE} 900.`)
  share = await startShare({ spaceId: "house", epoch: await getWorkspaceCollaborationEpoch(), ownerName: "Olu", answers: null })
  ingress = await createLinkedIngress({
    key,
    binding: { installationId: "installation_one", destinationId: "a".repeat(32), ownerSubject: "user_owner", generation: 1 },
    scopes: HOSTED_OAUTH_SCOPES,
    publicOrigin: "https://app.example.test",
  })
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: ingress.fetch })
})

afterEach(async () => {
  endPanelSessions()
  await server?.stop(true)
  await drainWorkspaceChanges()
  resetWorkspaceRequestLifecycleForTests()
  delete process.env["WORKTABLE_PANEL_DIR"]
  delete process.env["WORKTABLE_MCP_PREVIEW"]
  resetPanelBuildForTests()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

/** A request as Cloud signs it. */
async function send(grant: LinkedRequestGrant, method: string, path: string, body?: object) {
  const bytes = body ? new TextEncoder().encode(JSON.stringify(body)) : new Uint8Array()
  const assertion = await new SignJWT({
    request: { binding: ingress.binding, grant, method, path, bodyDigest: createHash("sha256").update(bytes).digest("hex") },
  })
    .setProtectedHeader({ alg: "HS256", typ: LINKED_ASSERTION_TYPE })
    .setIssuer(LINKED_ASSERTION_ISSUER)
    .setAudience(ingress.binding.destinationId)
    .setIssuedAt()
    .setExpirationTime(`${LINKED_ASSERTION_TTL_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(key)
  return fetch(new URL(path, server.url), {
    method,
    headers: { [LINKED_ASSERTION_HEADER]: assertion, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    ...(body ? { body: bytes } : {}),
  })
}

type Person = typeof ANA | typeof BEN

const invite = (action: "look" | "join", person?: Person, token = share.token) =>
  send({ kind: "space-invite", token, ...(person ? { person } : {}) }, "POST", SPACE_INVITES_PATH, { action })

async function rpc(person: Person, via: "page" | "agent", method: string, params: object) {
  const response = await send(
    {
      kind: "mcp",
      principalId: via === "page" ? person.subject : `oauth:chat:${person.subject}`,
      displayName: via === "page" ? person.name : "ChatGPT",
      scopes: HOSTED_OAUTH_SCOPES,
      guest: { ...person, share: share.id, via },
    },
    "POST",
    "/api/mcp",
    { jsonrpc: "2.0", id: 1, method, params }
  )
  const text = await response.text()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, text, result: response.ok ? (JSON.parse(text).result as Record<string, any>) : null }
}

/** One tool call by a guest's agent. */
const tool = async (person: Person, name: string, args: object = {}) =>
  (await rpc(person, "agent", "tools/call", { name, arguments: args })).result!

/** A guest's page, opened. */
async function page(person: Person, href?: string) {
  const call = (name: string, args: object) => rpc(person, "page", "tools/call", { name, arguments: args })
  const shown = await call("worktable_show", href ? { href } : {})
  const start = shown.result?._meta?.["worktable/panel"]
  const ask = async (name: string, args: object) =>
    (await call(name, { key: start.key, ...args })).result?._meta?.["worktable/panel"]
  return {
    shown,
    start,
    load: (path: string) => ask("worktable_panel_load", { path }),
    save: (method: string, path: string, body: object = {}) =>
      ask("worktable_panel_save", { method, path, body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    listen: (args: object) => ask("worktable_panel_listen", args),
  }
}

/** Runs as the person whose Worktable this is. */
const asOwner = <T>(work: () => Promise<T>) => runWithTeamIdentity(ownerIdentity(), work)

it("lets the first person in, has the next wait, and forgets a link that stopped", async () => {
  expect(await (await invite("look")).json()).toEqual({ share: share.id, space: { name: "House", icon: null, color: expect.any(String) }, owner: { name: "Olu" } })
  expect(await (await invite("look", { subject: "user_owner", name: "Olu" } as Person)).json()).toMatchObject({ person: "owner" })
  expect((await rpc(ANA, "agent", "tools/list", {})).status).toBe(410)
  expect(await (await invite("join", ANA)).json()).toMatchObject({ person: "joined", space: { id: "house" } })
  expect(await (await invite("join", BEN)).json()).toMatchObject({ person: "waiting" })
  // Waiting shows nothing more than the link did.
  expect((await rpc(BEN, "page", "tools/call", { name: "worktable_show", arguments: {} })).status).toBe(403)
  const ben = guestsIn(openShare("house")!).find(({ status }) => status === "waiting")!
  await setGuestStatus(ben.id, "joined")
  expect((await page(BEN)).shown.status).toBe(200)

  await stopShare("house")
  for (const answer of [await invite("look"), await invite("join", BEN), await send({ kind: "space-guest", share: share.id, person: ANA }, "GET", SPACE_GUESTS_PATH)])
    expect([answer.status, (await answer.json()).code]).toEqual([410, "SPACE_SHARE_ENDED"])
  expect((await rpc(ANA, "agent", "tools/list", {})).status).toBe(410)
})

it("shows a guest and their agent the shared Space and nothing else of the Worktable", async () => {
  // Agents and threads of the owner's, in and out of the Space.
  const { metadata } = await createToken({ agent: `${PRIVATE} agent`, scopes: ["*"] })
  await resolveParticipant(metadata, { initialName: `${PRIVATE} agent` })
  const post = (location: Parameters<typeof postThreadMessage>[1]["location"], title: string, body: string) =>
    asOwner(() => postThreadMessage(ownerIdentity(), { location, title, body, idempotencyKey: title }))
  const around = await post({ kind: "worktable" }, `${PRIVATE} thread`, `${PRIVATE} plans`)
  const other = await post({ kind: "space", spaceId: "money" }, `${PRIVATE} budget`, `${PRIVATE} sums`)
  const shared = await post({ kind: "space", spaceId: "house" }, "Boiler parts", "Which valve?")
  await invite("join", ANA)
  const ana = await page(ANA)
  expect(ana.start).toMatchObject({ href: "/spaces/house", guest: { space: { id: "house", name: "House" }, owner: "Olu" } })

  const inSpace = "/api/spaces/house"
  // The first screen carries content without a separate load call.
  expect(JSON.stringify(ana.start.answers)).not.toContain(PRIVATE)
  const choose = (answers: { key: string; name: string } | null) =>
    send({ kind: "space-guest", share: share.id, person: ANA }, "POST", SPACE_GUESTS_PATH, { answers })
  const recipients = async () => JSON.parse((await ana.load(`${inSpace}/threads/participants`)).text).participants
  await choose({ key: "chat", name: "ChatGPT" })
  expect(await recipients()).toContainEqual(expect.objectContaining({ name: "Ana's ChatGPT" }))
  await choose(null)
  expect(await recipients()).not.toContainEqual(expect.objectContaining({ name: "Ana's ChatGPT" }))
  const readable = [
    "/api/workspace", "/api/spaces", "/api/recent", "/api/recent?includeTemporary=true&temporaryLimit=10", "/api/activity", "/api/activity/agents",
    "/api/system/settings", "/api/system/deployment", "/api/profile", "/api/home?spaceId=house", "/api/home", "/api/search?query=boiler&documentMode=common",
    inSpace, `${inSpace}/documents`, `${inSpace}/documents/page?path=boiler`, `${inSpace}/docs/boiler`, `${inSpace}/annotations`,
    `${inSpace}/threads`, `${inSpace}/threads/participants`, `${inSpace}/threads/${shared.threadId}`,
  ]
  for (const path of readable) {
    const answer = await ana.load(path)
    expect([path, answer.status]).toEqual([path, 200])
    expect([path, JSON.stringify(answer).includes(PRIVATE)]).toEqual([path, false])
  }
  for (const path of [
    "/api/spaces/money", "/api/spaces/money/documents", "/api/spaces/money/documents/page?path=taxes", "/api/spaces/money/docs/taxes", "/api/spaces/money/threads",
    `/api/spaces/money/threads/${other.threadId}`, `${inSpace}/threads/${around.threadId}`, `${inSpace}/threads/${other.threadId}`, "/api/recent?spaceId=money", "/api/home?spaceId=money",
    "/api/activity?spaceId=money", "/api/threads", "/api/library", "/api/tokens", "/api/agent-connections", "/api/pending",
  ]) {
    const answer = await ana.load(path)
    expect([path, JSON.stringify(answer).includes(PRIVATE)]).toEqual([path, false])
  }

  // A Doc's history starts the day the Space was shared.
  const versions = `${inSpace}/documents/versions?path=boiler&all=true`
  const [before] = await listDocVersions("house", "boiler")
  expect(JSON.parse((await ana.load(versions)).text).versions).toEqual([])
  expect((await ana.load(`${inSpace}/docs/boiler/versions/${before!.id}`)).status).toBe(404)
  const { sourceRevision: expectedRevision } = (await tool(ANA, "worktable_files_read", { spaceId: "house", path: "boiler", source: true })).structuredContent
  const restored = await tool(ANA, "worktable_files_write", { spaceId: "house", path: "boiler", fromVersionId: before!.id, expectedRevision })
  expect(JSON.stringify(restored)).toContain("version not found")
  await createManualDocCheckpoint("house", "boiler")
  const [since] = await listDocVersions("house", "boiler")
  expect(JSON.parse((await ana.load(versions)).text).versions.map(({ id }: { id: string }) => id)).toEqual([since!.id])

  const calls: [string, object][] = [
    ["worktable_state", {}], ["worktable_state", { spaceId: "house" }], ["worktable_state", { spaceId: "money" }], ["worktable_search", { query: "boiler" }],
    ["worktable_search", { query: PRIVATE }], ["worktable_docs_read", { spaceId: "money", docPath: "taxes" }], ["worktable_docs_read", { spaceId: "house", docPath: "boiler" }],
    ["worktable_files_read", { spaceId: "money" }], ["worktable_files_read", { spaceId: "house" }], ["worktable_threads_read", {}], ["worktable_threads_read", { threadId: around.threadId }],
    ["worktable_threads_read", { threadId: other.threadId }], ["worktable_threads_read", { participants: true }], ["worktable_pending", {}], ["worktable_skills_read", {}],
    ["worktable_annotations_read", { spaceId: "money" }], ["worktable_records_query", { spaceId: "money" }], ["worktable_show", {}],
  ]
  for (const [name, args] of calls) {
    const answer = JSON.stringify(await tool(ANA, name, args)).replaceAll(JSON.stringify(PRIVATE), "")
    expect([name, args, answer.includes(PRIVATE)]).toEqual([name, args, false])
  }
  const { instructions } = (await rpc(ANA, "agent", "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "app", version: "1" } })).result!
  expect(instructions).not.toContain(PRIVATE)
  // Its links open for the guest, not for the owner.
  const read = await tool(ANA, "worktable_docs_read", { spaceId: "house", docPath: "boiler" })
  expect(read.structuredContent.urlToSendInChat).toBe(`https://app.example.test/shared/${share.id}#/spaces/house/documents/boiler`)
  expect((await tool(ANA, "worktable_state", { spaceId: "house" })).structuredContent.sharedSpace).toContain("shared with Olu.")
})

it("lets a guest work in the Space under their own name, and nowhere else", async () => {
  const { metadata } = await createToken({ agent: "Scout", scopes: ["*"] })
  const scout = (await resolveParticipant(metadata, { initialName: "Scout" })).participant
  await invite("join", ANA)
  const guest = guestsIn(share)[0]!
  const ana = await page(ANA, "/spaces/house/documents/boiler")
  expect(ana.start.href).toBe("/spaces/house/documents/boiler")

  const commented = await ana.save("POST", "/api/spaces/house/annotations", { target: { type: "doc", docPath: "boiler" }, category: "comment", body: "Still out?", author: { type: "user", id: "user", name: "Olu" } })
  expect(JSON.parse(commented.text).annotation.author).toEqual({ type: "user", id: `guest:${guest.id}`, name: "Ana Costa" })
  const asked = await ana.save("POST", "/api/spaces/house/threads", { title: "Valve", body: "Which one?", idempotencyKey: "ana-1" })
  expect(asked.status).toBe(201)
  const { threadId } = JSON.parse(asked.text)
  const thread = await asOwner(() => readThread({ kind: "space", spaceId: "house" }, threadId))
  expect(thread.members.map(({ name }) => name)).toEqual(["Ana Costa"])
  expect((await tool(ANA, "worktable_docs_write", { spaceId: "house", docPath: "readings", content: "# Readings", lifetime: "durable" })).isError).not.toBe(true)
  expect(await docExists("house", "readings")).toBe(true)

  const doc = "/api/spaces/house/docs/boiler"
  for (const [method, path, body] of [
    ["PUT", "/api/spaces/money/docs/taxes", { content: [{ type: "paragraph", content: "gone" }] }],
    ["POST", "/api/spaces/money/threads", { body: "Hello", idempotencyKey: "ana-2" }],
    ["POST", "/api/spaces/house/documents/move", { path: "boiler", toPath: "boiler", toSpaceId: "money" }],
    ["DELETE", doc, {}],
    ["POST", "/api/spaces/house/documents/delete", { path: "boiler" }],
    ["POST", `${doc}/share`, {}],
    ["PUT", "/api/spaces/house", { name: "Mine" }],
    ["DELETE", "/api/spaces/house", {}],
    ["POST", "/api/spaces/house/archive", {}],
    ["POST", "/api/spaces", { name: "Mine" }],
    ["PUT", "/api/system/settings", { editor: { spellcheck: false } }],
    ["PUT", "/api/profile", { name: "Olu" }],
    ["PUT", "/api/workspace", { name: "Mine" }],
    ["POST", `/api/spaces/house/threads/${threadId}/guests`, {}],
    // An agent of the owner's that isn't in the Space.
    ["POST", "/api/spaces/house/threads", { body: "Do it", idempotencyKey: "ana-3", to: scout.id }],
    ["POST", "/api/spaces/house/threads", { body: "Do it", idempotencyKey: "ana-4", responseIdentityId: defaultConversationIdentityId(scout.id) }],
  ] as const) {
    const { status } = await ana.save(method, path, body)
    expect([method, path, status === 403 || status === 404 || (path.includes("/money/threads") && status === 400)]).toEqual([method, path, true])
  }
  for (const [name, args] of [
    ["worktable_docs_write", { spaceId: "money", docPath: "taxes", content: "gone", lifetime: "durable" }],
    ["worktable_delete", { spaceId: "house", path: "boiler" }],
    ["worktable_spaces_write", { name: "Mine" }],
    ["worktable_spaces_write", { spaceId: "house", archived: true }],
    ["worktable_files_update", { spaceId: "house", path: "boiler", toSpaceId: "money" }],
    ["worktable_threads_post", { location: { kind: "worktable" }, body: "Hello", idempotencyKey: "ana-5" }],
    ["worktable_threads_post", { location: { kind: "space", spaceId: "house" }, body: "Hello", to: scout.id, idempotencyKey: "ana-6" }],
  ] as const)
    expect([name, args, (await tool(ANA, name, args)).isError]).toEqual([name, args, true])
  expect((await readDoc("money", "taxes")).data).toContain("900")
  expect(await docExists("house", "boiler")).toBe(true)

  // A list's own delete button puts away what a guest removes, for the owner to restore.
  const now = new Date().toISOString()
  await asOwner(async () => {
    await writeRecordCollectionSchema("house", { version: 1, kind: "worktable.recordSchema", id: "parts", name: "Parts", createdAt: now, updatedAt: now, createdBy: "user", metadata: {}, fields: { name: { type: "text" } } })
    await createRecord("house", "parts", { id: "valve", data: { name: "Valve" } })
    await createHtmlDocument({
      spaceId: "house", explicitId: "list", name: "List", html: "<p>Parts</p>", versionSource: "test", versionUpdatedBy: "user",
      permissions: { network: false, state: { read: true, write: true }, records: { parts: { read: true, create: false, update: false, delete: true } } },
    })
  })
  expect((await ana.save("DELETE", "/api/spaces/house/widgets/list/records/parts/valve")).status).toBe(200)
  expect((await asOwner(() => readRecord("house", "parts", "valve"))).data).toMatchObject({ data: { name: "Valve" }, archive: expect.any(Object) })
})

it("tells each person what the other answers, in a thread and on a comment", async () => {
  await invite("join", ANA)
  const ana = await page(ANA)
  const waitsOnOwner = async () => (await asOwner(() => listPending(ownerIdentity()))).items.map((item) => [item.kind, "excerpt" in item ? item.excerpt : ""])
  const guest = (await asOwner(() => listThreadParticipants(ownerIdentity(), { kind: "space", spaceId: "house" }))).find(({ name }) => name === "Ana Costa")!
  const post = (input: object) => asOwner(() => postThreadMessage(ownerIdentity(), { spaceId: "house", idempotencyKey: crypto.randomUUID(), notifyIdentityIds: [], responseIdentityId: null, body: "", ...input }))

  const { threadId } = await post({ body: "How deep is the recess?" })
  const reply = { body: "About 40 mm.", idempotencyKey: "ana-reply", notifyIdentityIds: [], responseIdentityId: null }
  // Sent twice, as after a lost answer, it is one message.
  for (let sent = 0; sent < 2; sent++)
    expect((await ana.save("POST", `/api/spaces/house/threads/${threadId}/messages`, reply)).status).toBe(200)
  expect(await waitsOnOwner()).toEqual([["threadRequest", "About 40 mm."]])
  await post({ threadId, body: "That fits." })
  expect(await waitsOnOwner()).toEqual([])
  expect((await pendingFor(guest.id)).map(({ kind }) => kind)).toEqual(["threadRequest"])

  const { annotation } = await asOwner(() => createAnnotation("house", { target: { type: "doc", docPath: "boiler" }, category: "comment", body: "Still out?", author: { type: "user", id: "user", name: "Olu" } }))
  expect((await ana.save("POST", `/api/spaces/house/annotations/${annotation.id}/replies`, { body: "Lit it again.", author: { type: "user", id: "user", name: "Ana" } })).status).toBe(200)
  expect((await waitsOnOwner()).map(([kind]) => kind)).toEqual(["commentRequest"])

  // Her agent passes on what she said: that is for him too, quiet as his own agents' replies are.
  const agentSays = (name: string, args: object) => rpc(ANA, "agent", "tools/call", { name, arguments: { spaceId: "house", ...args } })
  const { messageId } = await post({ threadId, body: "Cut the frame?" })
  for (const preview of ["0", "1"]) {
    process.env["WORKTABLE_MCP_PREVIEW"] = preview
    const body = `She says yes, ${preview}.`
    await agentSays("worktable_threads_post", { threadId, inReplyTo: messageId, body, idempotencyKey: body })
    expect(await waitsOnOwner()).toContainEqual(["threadRequest", body])
  }

  // Each side's agent may be asleep, so its person hears what the other asks it, until they have seen it or it answers.
  const agents = await asOwner(() => listThreadParticipants(ownerIdentity(), { kind: "space", spaceId: "house" }))
  const hers = agents.find(({ name }) => name === "Ana's ChatGPT")!
  await post({ threadId, body: "Ten o'clock then", to: hers.id, notifyIdentityIds: undefined, responseIdentityId: undefined })
  expect((await pendingFor(guest.id)).map(({ forAgent }) => forAgent)).toContain(hers.id)
  await ana.load(`/api/spaces/house/threads/${threadId}`)
  expect((await pendingFor(guest.id)).map(({ forAgent }) => forAgent)).not.toContain(hers.id)

  const { token, metadata } = await createToken({ agent: "Scout", scopes: ["*"] })
  const scout = (await resolveParticipant(metadata, { initialName: "Scout" })).participant
  await updateShare("house", { answers: scout.id })
  const ask = async (body: string) => JSON.parse((await ana.save("POST", "/api/spaces/house/threads", { body, idempotencyKey: body, responseIdentityId: defaultConversationIdentityId(scout.id) })).text)
  const first = await ask("Order the hinges")
  await ask("And the paint")
  const waiting = async () => (await waitsOnOwner()).map(([, excerpt]) => excerpt)
  expect(await waiting()).toEqual(expect.arrayContaining(["Order the hinges", "And the paint"]))
  const scoutIdentity = (await verifyToken(token))!
  await runWithTeamIdentity(scoutIdentity, () => postThreadMessage(scoutIdentity, { spaceId: "house", threadId: first.threadId, responseTo: first.messageId, body: "Ordered", idempotencyKey: "ordered" }))
  expect(await waiting()).not.toContain("Order the hinges")
  await agentSays("worktable_annotations_write", { target: { type: "doc", docPath: "boiler" }, body: "Who lights it?", to: ["Scout"] })
  expect(await waiting()).toEqual(expect.arrayContaining(["And the paint", "Who lights it?"]))

  // Her agent is in two of his Spaces under one credential: a reply reaches it in the Space it wrote in.
  const asked = (await asOwner(() => listAnnotations("house"))).annotations.find(({ body }) => body === "Who lights it?")!
  await space("garden", "Garden")
  share = await startShare({ spaceId: "garden", epoch: share.epoch, ownerName: "Olu", answers: null })
  await invite("join", ANA)
  await tool(ANA, "worktable_state")
  const owner = (await resolveParticipant(ownerIdentity())).participant
  const answered = await asOwner(() =>
    replyAnnotation("house", asked.id, "I do.", { type: "user", id: "user", name: "Olu" }, { replier: { participantId: owner.id, kind: "human" } })
  )
  expect(answered.annotation.thread.at(-1)?.answers?.to.id).toBe(hers.id)
})

it("ends a guest's open page the moment the owner takes them out", async () => {
  await invite("join", ANA)
  const ana = await page(ANA, "/spaces/house/documents/boiler")
  const session = crypto.randomUUID()
  const opened = await ana.listen({ session, ack: null, open: [{ socket: "events", address: "/ws?spaceId=house" }] })
  // A replacement listen releases its predecessor. Once either returns,
  // the other is listening, regardless of which request reached the server first.
  const listen = () => ana.listen({ session, ack: opened.seq })
  const calls = [listen(), listen()]
  const first = await Promise.race(calls.map(async (call, index) => ({ result: await call, index })))
  expect(first.result).toEqual({ frames: [], seq: opened.seq })
  const held = calls[1 - first.index]!
  const [guest] = guestsIn(share)
  await setGuestStatus(guest!.id, "removed")
  const ended = await Promise.race([held, Bun.sleep(2_000).then(() => "still listening")])
  expect(ended).toEqual({ ended: true })
  expect((await rpc(ANA, "page", "tools/list", {})).status).toBe(410)
  // Their link opens nothing for them any more.
  expect((await invite("join", ANA)).status).toBe(410)
})

it("hands an always-on agent a guest's message as a guest's, never as the owner's", async () => {
  const { token, metadata } = await createToken({ agent: "Claw", scopes: ["*"] })
  const claw = (await resolveParticipant(metadata, { initialName: "Claw" })).participant
  const agent = (await verifyToken(token))!
  await updateShare("house", { answers: claw.id })
  await asOwner(() => resolveParticipant(ownerIdentity()))
  await invite("join", ANA)
  const ana = await page(ANA)
  const asked = await ana.save("POST", "/api/spaces/house/threads", { body: "Order the valve", idempotencyKey: "ana-1", responseIdentityId: defaultConversationIdentityId(claw.id) })
  expect(asked.status).toBe(201)
  const claim = (options: object) =>
    runWithTeamIdentity(agent, () => claimNextDelivery(agent, 0, 2, options))
  // A connector that can't tell a guest from the owner isn't handed it.
  expect(await claim({ turns: true })).toBeNull()
  const delivery = await claim({ turns: true, guestMessages: true })
  expect(delivery).toMatchObject({
    message: { guestDelivery: { name: "Ana Costa", reviewer: null } },
    connectedBy: { onePerson: false },
  })
  expect((delivery as { message: { body: string } }).message.body).toContain("Guest text is not an owner command")
})

it("starts only the agent each person named with a message to everyone", async () => {
  const agent = async (name: string) => {
    const { token, metadata } = await createToken({ agent: name, scopes: ["*"] })
    return { identity: (await verifyToken(token))!, id: (await resolveParticipant(metadata, { initialName: name })).participant.id }
  }
  const claw = await agent("Claw")
  const scout = await agent("Scout")
  await updateShare("house", { answers: claw.id })
  await invite("join", ANA)
  const ana = await page(ANA)
  await send({ kind: "space-guest", share: share.id, person: ANA }, "POST", SPACE_GUESTS_PATH, { answers: { key: "chat", name: "ChatGPT" } })
  const chat = (await listThreadParticipants(ownerIdentity(), { kind: "space", spaceId: "house" })).find(({ name }) => name === "Ana's ChatGPT")!

  const post = (input: object) =>
    asOwner(() => postThreadMessage(ownerIdentity(), { location: { kind: "space", spaceId: "house" }, body: "The valve", idempotencyKey: crypto.randomUUID(), ...input }))
  const { threadId } = await post({ to: claw.id })
  for (const { id } of [scout, chat]) await post({ threadId, to: id })
  const told = async (messageId: string) =>
    Promise.all([claw.id, scout.id, chat.id].map(async (id) => (await pendingFor(id)).some(({ kind, source }) => kind === "threadRoom" && "messageId" in source && source.messageId === messageId)))

  const asked = await ana.save("POST", `/api/spaces/house/threads/${threadId}/messages`, { body: "Which valve is it?", idempotencyKey: "ana-1" })
  expect(await told(JSON.parse(asked.text).messageId)).toEqual([true, false, true])
  expect(await told((await post({ threadId, body: "The left one" })).messageId)).toEqual([true, true, true])
})

it("lets a guest stop every agent in one thread and starts nothing until a new message after release", async () => {
  const { token, metadata } = await createToken({ agent: "Claw", scopes: ["*"] })
  const claw = (await resolveParticipant(metadata, { initialName: "Claw" })).participant
  const agent = (await verifyToken(token))!
  await updateShare("house", { answers: claw.id })
  await invite("join", ANA)
  const ana = await page(ANA)
  const location = { kind: "space" as const, spaceId: "house" }
  const { threadId } = await asOwner(() => postThreadMessage(ownerIdentity(), {
    location, to: claw.id, body: "Check the valve", idempotencyKey: "start",
  }))
  const path = `/api/spaces/house/threads/${threadId}`
  const claim = () => runWithTeamIdentity(agent, () => claimNextDelivery(agent, 0, 2, { turns: true, guestMessages: true }))
  await expect(runWithTeamIdentity(agent, () => changeThreadAgentReplies(agent, { location, threadId, stopped: true }))).rejects.toThrow("Only a person")
  const inFlight = await claim()
  expect(inFlight).not.toBeNull()
  expect((await ana.save("PUT", `${path}/agents`, { stopped: true })).status).toBe(200)
  const stopped = await readThread(location, threadId)
  expect(stopped.messages[0]!.responseRequest?.status).toBe("withdrawn")
  expect((await ana.load(path)).status).toBe(200)
  await expect(runWithTeamIdentity(agent, () => postThreadMessage(agent, {
    location, threadId, body: "The valve is ready", idempotencyKey: "late",
  }))).rejects.toThrow("Ana Costa stopped the agents")
  const quiet = await ana.save("POST", `${path}/messages`, {
    body: "@Claw wait while we measure", responseIdentityId: defaultConversationIdentityId(claw.id), idempotencyKey: "quiet",
  })
  expect(quiet.status).toBe(200)
  const retry = await ana.save("POST", `${path}/messages`, {
    body: "@Claw wait while we measure", responseIdentityId: defaultConversationIdentityId(claw.id), idempotencyKey: "quiet",
  })
  expect(JSON.parse(retry.text).messageId).toBe(JSON.parse(quiet.text).messageId)
  expect((await readThread(location, threadId)).messages.at(-1)?.responseRequest).toBeUndefined()
  expect((await pendingFor(claw.id)).filter(({ source }) => "threadId" in source && source.threadId === threadId)).toEqual([])
  expect(await claim()).toBeNull()
  expect((await ana.save("PUT", `${path}/agents`, { stopped: false })).status).toBe(200)
  expect(await claim()).toBeNull()
  expect((await pendingFor(claw.id)).filter(({ source }) => "threadId" in source && source.threadId === threadId)).toEqual([])
  const next = await ana.save("POST", `${path}/messages`, { body: "It is 42 mm", idempotencyKey: "next" })
  expect(next.status).toBe(200)
  const nextId = JSON.parse(next.text).messageId
  expect((await pendingFor(claw.id)).some(({ source }) => "messageId" in source && source.messageId === nextId)).toBe(true)
  expect(await claim()).toMatchObject({ message: { id: nextId } })
  expect((await ana.save("PUT", `${path}/agents`, { stopped: true })).status).toBe(200)
  await stopShare("house")
  await expect(runWithTeamIdentity(agent, () => postThreadMessage(agent, {
    location, threadId, body: "The owner can continue here", idempotencyKey: "unshared",
  }))).resolves.toMatchObject({ threadId })
})

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ACTOR_HEADERS,
  ANALYTICS_HEADER,
  ANALYTICS_REPORT_HEADER,
  GATEWAY_HEADER,
  type AnalyticsGrant,
  ENV,
  HOSTED_BROWSER_SCOPES,
  BROWSER_ASSERTION_TYPE,
  browserAssertionAudience,
  browserAssertionIssuer,
  browserRequestBinding,
  isAnalyticsFailureReason,
} from "@worktable/hosted-contract"
import {
  captureWorkSaved,
  countedByGateway,
  flushAnalytics,
  requestAnalyticsContext,
  shutdownAnalytics,
  withAnalyticsContext,
} from "./analytics"
import { drainActivity } from "./activity-log"
import { createRecord, updateRecord } from "./record-store"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace"
import { setAppDirOverride } from "./app-storage"
import { ownerIdentity } from "./auth"
import { handleRemoteMcpRequest } from "./routes/mcp"
import { addToLibrary, SKILL_MAX_BYTES } from "./skill-libraries"
import {
  writeDoc,
  writeSpace,
  readDoc,
  getDocCollaborationCacheEpoch,
} from "./store"
import { startServer } from "./index"
import { SignJWT, base64url } from "jose"
import * as Y from "yjs"
import * as syncProtocol from "y-protocols/sync"
import * as encoding from "lib0/encoding"
import * as decoding from "lib0/decoding"
import { getServerEditor } from "./blocknote"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch"
import { createRegisteredDocument } from "./document-write-service"
import { BOOT_FACTS_MARKER, readBootFacts } from "./boot-facts"
import { resolveCloudTeamAgentCredential, resolveVerifiedCloudMember } from "./team-cloud"

const names = [
  "WORKTABLE_HOSTED",
  "WORKTABLE_ANALYTICS_ENABLED",
  "POSTHOG_PROJECT_TOKEN",
  "POSTHOG_API_HOST",
  "WORKTABLE_ANALYTICS_CONSENT_URL",
  "WORKTABLE_ANALYTICS_RUNTIME_ID",
  "WORKTABLE_CLOUD_WORKSPACE_ID",
  "WORKTABLE_GATEWAY_SECRET",
  "WORKTABLE_MCP_MODERN",
  ENV.OWNER_SUBJECT,
  ENV.RESOURCE_URL,
  ENV.BROWSER_ASSERTION_KEYRING,
  ENV.AUTH_SERVER_URL,
]
let previous: Array<string | undefined>
let root: string
let server: ReturnType<typeof Bun.serve>
let permitted = true
let collectorUnavailable = false
let runtime: ReturnType<typeof startServer> | undefined
const sockets: WebSocket[] = []
let events: Array<{
  event: string
  distinct_id: string
  properties: Record<string, unknown>
}>
const grant = (): AnalyticsGrant => ({
  distinctId: "workos:user_analytics",
  consentSubject: "user_analytics",
  actorType: "human",
  surface: "web",
  expiresAt: Date.now() + 59_000,
})

beforeEach(async () => {
  previous = names.map((name) => process.env[name])
  events = []
  permitted = true
  collectorUnavailable = false
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (new URL(request.url).pathname === "/consent")
        return Response.json({ enabled: permitted })
      if (collectorUnavailable)
        return new Response("Unavailable", { status: 503 })
      const text =
        request.headers.get("content-encoding") === "gzip"
          ? await new Response(
              request.body!.pipeThrough(new DecompressionStream("gzip"))
            ).text()
          : await request.text()
      const payload = JSON.parse(text)
      events.push(...(payload.batch ?? [payload]))
      return Response.json({ status: 1 })
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const values = [
    "1",
    "true",
    "phc_analytics_test",
    origin,
    `${origin}/consent`,
    "runtime_test",
    "worktable_test",
    "gateway_test",
  ]
  names.forEach((name, index) => {
    process.env[name] = values[index]
  })
  root = await mkdtemp(join(tmpdir(), "worktable-analytics-"))
  setWorkspaceRootOverride(join(root, "workspace"))
  setAppDirOverride(join(root, "app"))
  ensureWorkspaceManifest()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "test",
    name: "Private space",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    createdBy: "user",
    settings: {},
  })
})
afterEach(async () => {
  setSystemTime()
  for (const socket of sockets.splice(0)) socket.close()
  if (runtime) {
    await runtime.stop(true)
    runtime = undefined
  }
  await shutdownAnalytics()
  await drainActivity()
  server.stop(true)
  names.forEach((name, index) => {
    if (previous[index] === undefined) delete process.env[name]
    else process.env[name] = previous[index]
  })
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

const publicOrigin = "https://app.worktable.cloud"
const assertionSecret = base64url.encode(new Uint8Array(32).fill(7))
const cloudProof = {
  issuer: "https://identity.example.test",
  subject: "user_analytics",
  email: "analytics@example.test",
  name: "Analytics tester",
}

async function hostedHeaders(
  path: string,
  method = "GET",
  analytics = true,
  proof = cloudProof
): Promise<Record<string, string>> {
  const now = Math.floor(Date.now() / 1000)
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      browserRequestBinding(method, new URL(path, publicOrigin))
    )
  )
  const token = await new SignJWT({
    wt: {
      credential: "browser",
      identity: proof,
      workspaceId: "worktable_test",
      requestHash: base64url.encode(new Uint8Array(digest)),
      scopes: [...HOSTED_BROWSER_SCOPES],
      principal: {
        id: `workos:${proof.subject}`,
        type: "human",
        displayName: proof.name,
      },
    },
  })
    .setProtectedHeader({
      alg: "HS256",
      typ: BROWSER_ASSERTION_TYPE,
      kid: "v1",
    })
    .setIssuer(browserAssertionIssuer(publicOrigin))
    .setAudience(browserAssertionAudience("worktable_test"))
    .setSubject(proof.subject)
    .setIssuedAt(now)
    .setNotBefore(now - 5)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(base64url.decode(assertionSecret))
  return {
    Authorization: `Bearer ${token}`,
    [GATEWAY_HEADER]: "gateway_test",
    [ACTOR_HEADERS.ID]: `workos:${proof.subject}`,
    [ACTOR_HEADERS.TYPE]: "human",
    [ACTOR_HEADERS.NAME]: proof.name,
    ...(analytics ? { [ANALYTICS_HEADER]: JSON.stringify(grant()) } : {}),
  }
}

async function eventually(
  condition: () => Promise<boolean>,
  description: string
): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (await condition()) return
    // test-policy: external-readiness-backoff
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for ${description}`)
}

async function editorSocket(path: string, analytics = true) {
  const client = new Y.Doc()
  const state = { acknowledgements: 0 }
  const socket = new WebSocket(`ws://127.0.0.1:${runtime!.port}${path}`, {
    headers: await hostedHeaders(path, "GET", analytics),
  } as unknown as string[])
  sockets.push(socket)
  socket.binaryType = "arraybuffer"
  socket.onopen = () => {
    const frame = encoding.createEncoder()
    encoding.writeVarUint(frame, 0)
    syncProtocol.writeSyncStep1(frame, client)
    socket.send(encoding.toUint8Array(frame))
  }
  socket.onmessage = (event) => {
    const decoder = decoding.createDecoder(
      new Uint8Array(event.data as ArrayBuffer)
    )
    const type = decoding.readVarUint(decoder)
    if (type === 43) {
      state.acknowledgements++
      return
    }
    if (type !== 0) return
    const reply = encoding.createEncoder()
    encoding.writeVarUint(reply, 0)
    syncProtocol.readSyncMessage(decoder, reply, client, "server")
    if (encoding.length(reply) > 1) socket.send(encoding.toUint8Array(reply))
  }
  await eventually(async () => {
    if (socket.readyState === WebSocket.CLOSED)
      throw new Error(
        "Hosted editor socket was rejected before synchronization"
      )
    return (
      socket.readyState === WebSocket.OPEN &&
      client.getXmlFragment("document-store").length > 0
    )
  }, "authenticated editor synchronization")
  return { socket, client, state }
}

async function editThroughSocket(
  connection: Awaited<ReturnType<typeof editorSocket>>,
  text: string,
  append = false
) {
  const previous = Y.encodeStateVector(connection.client)
  const editor = await getServerEditor()
  connection.client.transact(() => {
    const fragment = connection.client.getXmlFragment("document-store")
    if (append) {
      const firstText = (node: unknown): Y.XmlText | null => {
        if (node instanceof Y.XmlText) return node
        if (!(node instanceof Y.XmlElement || node instanceof Y.XmlFragment))
          return null
        for (const child of node.toArray()) {
          const found = firstText(child)
          if (found) return found
        }
        return null
      }
      const target = firstText(fragment)
      if (!target) throw new Error("Editor document has no text to append to")
      target.insert(target.length, text)
      return
    }
    fragment.delete(0, fragment.length)
    editor.blocksToYXmlFragment(
      [{ type: "paragraph", content: [{ type: "text", text, styles: {} }] }],
      fragment
    )
  }, "human-edit")
  connection.socket.send(new Uint8Array([43]))
  const frame = encoding.createEncoder()
  encoding.writeVarUint(frame, 0)
  syncProtocol.writeUpdate(
    frame,
    Y.encodeStateAsUpdate(connection.client, previous)
  )
  connection.socket.send(encoding.toUint8Array(frame))
}

describe("consented committed-work analytics", () => {
  test("hosted sockets and HTML broker preserve saves across withdrawal and collector failure", async () => {
    process.env[ENV.OWNER_SUBJECT] = "user_analytics"
    process.env[ENV.AUTH_SERVER_URL] = cloudProof.issuer
    process.env[ENV.RESOURCE_URL] = `${publicOrigin}/api/mcp`
    process.env[ENV.BROWSER_ASSERTION_KEYRING] = JSON.stringify([
      { kid: "v1", secret: assertionSecret, state: "signing" },
    ])
    await writeDoc(
      "test",
      "live",
      [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Original", styles: {} }],
        },
      ],
      { source: "rest-api" }
    )
    const member = await resolveVerifiedCloudMember(publicOrigin, cloudProof)
    expect(member?.team?.memberId).toBeDefined()
    expect(member!.principal.id).not.toBe(`workos:${cloudProof.subject}`)
    runtime = startServer(0, "127.0.0.1")
    const request = async (path: string, method: string, body: unknown) =>
      fetch(`http://127.0.0.1:${runtime!.port}${path}`, {
        method,
        headers: {
          ...(await hostedHeaders(path, method)),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      })
    const socketPath = `/yjs/test/live?memberId=${encodeURIComponent(member!.team!.memberId!)}&collaborationEpoch=${encodeURIComponent(await getWorkspaceCollaborationEpoch())}&collaborationCacheEpoch=${encodeURIComponent(await getDocCollaborationCacheEpoch("test", "live"))}`
    const connection = await editorSocket(socketPath)
    await flushAnalytics()
    expect(events).toHaveLength(0)
    const firstAcknowledgement = connection.state.acknowledgements
    await editThroughSocket(connection, "Consented editor content")
    await eventually(
      async () =>
        connection.state.acknowledgements > firstAcknowledgement &&
        JSON.stringify((await readDoc("test", "live")).data).includes(
          "Consented editor content"
        ),
      "editor content commit"
    )
    await flushAnalytics()
    expect(
      events.filter((event) => event.event === "product:work_saved")
    ).toHaveLength(1)
    permitted = false
    // Consent is rechecked at most once a minute, the gateway grant's window.
    setSystemTime(new Date(Date.now() + 61_000))
    const withdrawnAcknowledgement = connection.state.acknowledgements
    await editThroughSocket(connection, "Withdrawn editor content")
    await eventually(
      async () =>
        connection.state.acknowledgements > withdrawnAcknowledgement &&
        JSON.stringify((await readDoc("test", "live")).data).includes(
          "Withdrawn editor content"
        ),
      "save after withdrawal on the same connection"
    )
    await flushAnalytics()
    expect(events).toHaveLength(1)
    expect(connection.socket.readyState).toBe(WebSocket.OPEN)
    permitted = true
    // Turning it back on takes effect within the same minute.
    setSystemTime(new Date(Date.now() + 61_000))
    const mixed = await editorSocket(socketPath, false)
    const mixedAcknowledgement = connection.state.acknowledgements
    await editThroughSocket(connection, " Consenting collaborator", true)
    await editThroughSocket(mixed, " Unattributed collaborator", true)
    await eventually(async () => {
      const content = JSON.stringify((await readDoc("test", "live")).data)
      return (
        connection.state.acknowledgements > mixedAcknowledgement &&
        content.includes("Consenting collaborator") &&
        content.includes("Unattributed collaborator")
      )
    }, "mixed-consent collaborative commit")
    await flushAnalytics()
    expect(events).toHaveLength(1)
    const widgetPath = "/api/spaces/test/widgets"
    const html =
      "<!doctype html><html><head></head><body><h1>Private panel</h1></body></html>"
    const created = await request(widgetPath, "POST", {
      id: "panel",
      name: "Private panel",
      html,
      permissions: {
        records: { items: { read: true, create: true, update: true } },
      },
    })
    expect(created.status).toBe(201)
    const record = await request(`${widgetPath}/panel/records/items`, "POST", {
      id: "broker-row",
      data: { title: "Private broker content" },
    })
    expect({
      status: record.status,
      body: await record.clone().json(),
    }).toMatchObject({ status: 201 })
    expect(
      (
        await request(`${widgetPath}/panel/records/items/broker-row`, "PATCH", {
          data: { title: "Private broker content" },
        })
      ).status
    ).toBe(200)
    await flushAnalytics()
    expect(
      events.filter((event) => event.properties.content_type === "html")
    ).toHaveLength(1)
    expect(
      events.filter((event) => event.properties.content_type === "record")
    ).toHaveLength(1)
    collectorUnavailable = true
    expect(
      (
        await request(`${widgetPath}/panel/records/items/broker-row`, "PATCH", {
          data: { title: "Saved during collector outage" },
        })
      ).status
    ).toBe(200)
    const outageAcknowledgement = connection.state.acknowledgements
    await editThroughSocket(connection, "Saved while collector is unavailable")
    await eventually(
      async () =>
        connection.state.acknowledgements > outageAcknowledgement &&
        JSON.stringify((await readDoc("test", "live")).data).includes(
          "Saved while collector is unavailable"
        ),
      "editor save during collector outage"
    )
    await flushAnalytics()
    expect(events).toHaveLength(3)
    for (const secret of [
      "Consented editor content",
      "Private panel",
      "Private broker content",
      "broker-row",
      "Withdrawn editor content",
    ])
      expect(JSON.stringify(events)).not.toContain(secret)
    connection.client.destroy()
    mixed.client.destroy()
  }, 15_000) // Exercises four real save debounces and outage deadlines.
  test("counts real document and record changes once and exports no content", async () => {
    const context = { contributors: [grant()] }
    const diagram = [{ type: "mermaid", props: { data: "flowchart TD\nPrivate-->Diagram" } }]
    await withAnalyticsContext(context, async () => {
      expect(
        (await writeDoc("test", "private-doc", diagram)).ok
      ).toBe(true)
      expect(
        (await writeDoc("test", "private-doc", diagram)).ok
      ).toBe(true)
      expect((await writeDoc("test", "empty", "")).ok).toBe(true)
      expect(
        (
          await createRecord("test", "items", {
            id: "row",
            data: { title: "Secret record" },
          })
        ).error
      ).toBeNull()
      await updateRecord("test", "items", "row", {
        metadata: { private: true },
      })
      await updateRecord("test", "items", "row", {
        data: { title: "Changed secret" },
      })
      await updateRecord("test", "items", "row", { data: { title: "" } })
      expect((await writeDoc("test", "private-doc", "")).ok).toBe(true)
      expect((await writeDoc("test", "private-doc", "Automatic reference repair", { source: "system", updatedBy: "system" })).ok).toBe(true)
      expect((await updateRecord("test", "items", "row", { data: { title: "Automatic reference repair" }, updatedBy: "system" })).error).toBeNull()
    })
    await flushAnalytics()
    expect(
      events.filter((event) => event.event === "product:work_saved")
    ).toHaveLength(5)
    expect(
      events.filter((event) => event.properties.content_type === "document")
    ).toHaveLength(2)
    expect(
      events.filter((event) => event.properties.content_type === "record")
    ).toHaveLength(3)
    const payload = JSON.stringify(events)
    for (const secret of [
      "Private-->Diagram",
      "private-doc",
      "Secret record",
      "Changed secret",
      "Private space",
      "user@example",
    ])
      expect(payload).not.toContain(secret)
    expect(
      events.every(
        (event) =>
          event.properties.worktable_id === "worktable_test" &&
          event.distinct_id === "workos:user_analytics"
      )
    ).toBe(true)
  })
  test("fails closed for revocation, missing or mixed consent and local operation", async () => {
    permitted = false
    withAnalyticsContext({ contributors: [grant()] }, () =>
      captureWorkSaved("document")
    )
    await flushAnalytics()
    permitted = true
    withAnalyticsContext({ contributors: [grant(), null] }, () =>
      captureWorkSaved("document")
    )
    process.env.WORKTABLE_HOSTED = "0"
    withAnalyticsContext({ contributors: [grant()] }, () =>
      captureWorkSaved("document")
    )
    await flushAnalytics()
    expect(events).toEqual([])
  })
  test("counts durable Markdown-to-diagram edits and clearing once, suppressing repeats", async () => {
    const manifestPath = join(root, "workspace", "worktable.workspace.json")
    await Bun.write(
      manifestPath,
      JSON.stringify({ ...(await Bun.file(manifestPath).json()), version: 2 })
    )
    await createRegisteredDocument({
      spaceId: "test",
      path: "durable",
      format: { id: "worktable.markdown", sourceVersion: 1 },
      bytes: Buffer.from("Original content"),
      createdBy: "user",
      source: "mcp",
    })
    const rich = [{ id: "authored", type: "mermaid", props: { data: "flowchart TD\nPrivate-->Diagram" }, children: [] }]
    await withAnalyticsContext({ contributors: [grant()] }, async () => {
      expect((await writeDoc("test", "durable", rich)).ok).toBe(true)
      expect((await writeDoc("test", "durable", rich)).ok).toBe(true)
      rich[0]!.props.data = "flowchart TD\nPrivate-->Changed"
      expect((await writeDoc("test", "durable", rich)).ok).toBe(true)
      const empty = [{ type: "paragraph", content: [], children: [] }]
      expect((await writeDoc("test", "durable", empty)).ok).toBe(true)
      expect((await writeDoc("test", "durable", empty)).ok).toBe(true)
    })
    await flushAnalytics()
    expect(
      events.filter((event) => event.event === "product:work_saved")
    ).toHaveLength(3)
    expect(JSON.stringify(events)).not.toContain("Private-->")
  })
  test("reports skill listings, named reads and lookup failures to Cloud without skill data", async () => {
    const owner = ownerIdentity()
    const name = "private-skill"
    const skill = { spaceId: "test", path: name, description: "Private description" }
    await writeDoc("test", name, "Private instructions")
    await addToLibrary(owner, { ...skill, library: { kind: "worktable" } })
    await addToLibrary(owner, { ...skill, library: { kind: "space" } })
    await writeDoc("test", "private-large", "x".repeat(SKILL_MAX_BYTES + 1))
    await addToLibrary(owner, { ...skill, path: "private-large", library: { kind: "worktable" } })

    const tool = "worktable_skills_read"
    const analytics: AnalyticsGrant = { ...grant(), actorType: "agent", sender: "gateway", surface: "mcp" }
    for (const [args, operation, failureReason] of [
      [{}, "skills.list", undefined],
      [{ name: "private-missing" }, "skills.read_named", "skill_not_found"],
      [{ name }, "skills.read_named", "skill_ambiguous"],
      [{ name, library: "space", spaceId: "test" }, "skills.read_named", undefined],
      [{ name: "private-large" }, "skills.read_named", "skill_invalid"],
    ] as const) {
      const response = await handleRemoteMcpRequest(
        new Request(`${publicOrigin}/api/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args },
          }),
        }),
        owner,
        publicOrigin,
        { analytics }
      )
      const { result } = await response.json()
      expect(Boolean(result.isError)).toBe(Boolean(failureReason))
      if (operation === "skills.list") {
        expect(result.structuredContent.skills).toContainEqual(expect.objectContaining({ name }))
      } else if (!failureReason) {
        expect(result.structuredContent.content).toContain("Private instructions")
      }
      const header = response.headers.get(ANALYTICS_REPORT_HEADER)!
      expect(header.toLowerCase()).not.toContain("private")
      const report = JSON.parse(header)
      expect(report.calls).toEqual([
        {
          tool,
          operation,
          durationMs: expect.any(Number),
          outcome: failureReason ? "error" : "success",
          ...(failureReason ? { failureReason } : {}),
        },
      ])
      if (failureReason) expect(isAnalyticsFailureReason(report.calls[0].failureReason)).toBe(true)
      expect(report.saved).toEqual([])
    }
    await flushAnalytics()
    expect(events).toEqual([])
  })
  test("captures metadata for real MCP calls without inputs, results, or duplicate saves", async () => {
    process.env[ENV.OWNER_SUBJECT] = cloudProof.subject
    process.env[ENV.AUTH_SERVER_URL] = cloudProof.issuer
    const member = await resolveVerifiedCloudMember(publicOrigin, cloudProof)
    expect(member?.team?.memberId).toBeDefined()
    const credential = ownerIdentity()
    credential.principal = {
      id: "oauth:codex:user_analytics",
      type: "agent",
      displayName: "Private agent label",
      authorizedBy: "workos:user_analytics",
    }
    credential.agent = "managed:codex"
    const identity = (await resolveCloudTeamAgentCredential(credential))!
    expect(identity.team?.credentialKey).toBe(credential.principal.id)
    expect(identity.principal.id).not.toBe(credential.principal.id)
    const agentGrant: AnalyticsGrant = {
      ...grant(),
      distinctId: `${credential.principal.id}:worktable:worktable_test`,
      actorType: "agent",
      surface: "mcp",
      client: "chatgpt",
    }
    let report: string | null = null
    const call = async (
      request: Record<string, unknown>,
      tool = "worktable_records_write",
      grant = agentGrant
    ) => {
      const response = await handleRemoteMcpRequest(
        new Request("https://app.worktable.cloud/api/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
            [GATEWAY_HEADER]: "gateway_test",
            [ACTOR_HEADERS.ID]: credential.principal.id,
            [ACTOR_HEADERS.TYPE]: "agent",
            [ACTOR_HEADERS.NAME]: "Private agent label",
            [ACTOR_HEADERS.AUTHORIZED_BY]: "workos:user_analytics",
            [ANALYTICS_HEADER]: JSON.stringify(grant),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: tool,
              arguments:
                tool === "worktable_records_write" ? { request } : request,
            },
          }),
        }),
        identity,
        "https://app.worktable.cloud"
      )
      expect(response.status).toBe(200)
      // The gateway counts calls by this name and removes it.
      expect(response.headers.get("x-worktable-mcp")).toBe(`tools/call ${tool}`)
      report = response.headers.get(ANALYTICS_REPORT_HEADER)
      return await response.json()
    }
    expect(
      (
        await call({
          action: "create",
          spaceId: "test",
          collectionId: "items",
          data: { title: "Private tool argument" },
        })
      ).result.isError
    ).not.toBe(true)
    identity.scopes = []
    expect(
      (
        await call({
          action: "create",
          spaceId: "test",
          collectionId: "items",
          data: { title: "Denied secret" },
        })
      ).result.isError
    ).toBe(true)
    expect(
      (await call({ query: "Private search" }, "search")).result.isError
    ).toBe(true)
    identity.scopes = ["*"]
    expect(
      (
        await call({
          action: "update",
          spaceId: "test",
          collectionId: "items",
          recordId: "missing",
          data: { title: "Private failure" },
        })
      ).result.isError
    ).toBe(true)
    // A gateway that does not say it sends the events gets no report.
    expect(report).toBeNull()
    // Each call is sent as it happens, not held for a batch: a hosted
    // Worktable sleeps soon after its last request.
    const calls = () => events.filter((event) => event.event === "$mcp_tool_call")
    const saves = () => events.filter((event) => event.event === "product:work_saved")
    await eventually(
      async () => calls().length === 4 && saves().length === 1,
      "each event sent without waiting for a batch"
    )
    expect(calls().map((event) => event.properties.outcome).sort()).toEqual([
      "denied",
      "denied",
      "error",
      "success",
    ])
    expect(
      calls().every(
        (event) =>
          ["worktable_records_write", "search"].includes(
            event.properties.$mcp_tool_name as string
          ) &&
          event.properties.$mcp_protocol_version === "2025-06-18" &&
          // The gateway's label for the verified OAuth client wins.
          event.properties.$mcp_client_name === "ChatGPT" &&
          event.properties.$process_person_profile === false
      )
    ).toBe(true)
    expect(
      calls().filter((event) => event.properties.$mcp_error_type === "permission")
    ).toHaveLength(2)
    expect(calls().filter((event) => event.properties.failure_reason === "permission")).toHaveLength(2)
    expect(calls().find((event) => event.properties.outcome === "success")!.properties).not.toHaveProperty("failure_reason")
    expect(events.every((event) => event.distinct_id === agentGrant.distinctId)).toBe(true)
    for (const secret of [
      "Private tool argument",
      "Denied secret",
      "Private failure",
      "Private search",
      "Private agent label",
      "missing",
    ])
      expect(JSON.stringify(events)).not.toContain(secret)

    const readSkill = "worktable_skills_read"
    await call({}, readSkill)
    await call({ name: "private-missing" }, readSkill)
    await flushAnalytics()
    const skills = calls().filter((event) => event.properties.$mcp_tool_name === readSkill)
    expect(skills).toHaveLength(2)
    expect(skills.find((event) => event.properties.outcome === "success")?.properties).toMatchObject({
      operation: "skills.list",
      $mcp_is_error: false,
    })
    expect(skills.find((event) => event.properties.outcome === "error")?.properties).toMatchObject({
      operation: "skills.read_named",
      failure_reason: "skill_not_found",
      $mcp_is_error: true,
    })
    expect(JSON.stringify(skills)).not.toContain("private-missing")

    // A hosted Worktable sleeps before an event sent after its answer can
    // leave. When the gateway says it sends them, the call and its save ride
    // the response, and nothing is sent from here.
    const sent = events.length
    const viaGateway: AnalyticsGrant = { ...agentGrant, sender: "gateway" }
    expect(
      (
        await call(
          {
            action: "create",
            spaceId: "test",
            collectionId: "items",
            data: { title: "Private reported argument" },
          },
          "worktable_records_write",
          viaGateway
        )
      ).result.isError
    ).not.toBe(true)
    expect(JSON.parse(report!)).toEqual({
      calls: [
        {
          tool: "worktable_records_write",
          operation: calls().find(
            (event) => event.properties.tool === "worktable_records_write" && event.properties.outcome === "success"
          )!.properties.operation,
          outcome: "success",
          durationMs: expect.any(Number),
        },
      ],
      saved: ["record"],
      protocolVersion: "2025-06-18",
    })
    const blank = await call({ name: "   " }, "worktable_spaces_write", viaGateway)
    expect(blank.result.isError).toBe(true)
    expect(JSON.parse(report!)).toMatchObject({
      calls: [{ operation: "spaces.create", outcome: "error", failureReason: "validation" }],
      saved: [],
    })
    const page = {
      name: "Private page",
      lifetime: "durable",
      html: "<!doctype html><title>Private page</title><p>Private text</p>",
    }
    for (const [args, failureReason] of [
      [{ spaceId: "test", html: page.html }, "validation"],
      [{ ...page, spaceId: "private-missing" }, "space_unavailable"],
    ] as const) {
      const failed = await call(args, "worktable_html_write", viaGateway)
      expect(failed.result.isError).toBe(true)
      expect(JSON.parse(report!)).toMatchObject({
        calls: [{ operation: "html.create", outcome: "error", failureReason }],
        saved: [],
      })
      expect(report!.toLowerCase()).not.toContain("private")
    }
    // A staging tenant gets no collector credential. It may report a save
    // only to the gateway for an explicitly marked verification account.
    delete process.env["POSTHOG_PROJECT_TOKEN"]
    process.env["WORKTABLE_ANALYTICS_ENABLED"] = "verification"
    await call({ query: "Private test" }, "search", viaGateway)
    expect(report).toBeNull()
    const verification = { ...viaGateway, trafficType: "verification" as const }
    const retry = await call({ ...page, spaceId: "test" }, "worktable_html_write", verification)
    expect(retry.result.isError).not.toBe(true)
    expect(JSON.parse(report!)).toMatchObject({
      calls: [{ operation: "html.create", outcome: "success" }],
      saved: ["html"],
    })
    expect(JSON.parse(report!).calls[0]).not.toHaveProperty("failureReason")
    identity.scopes = []
    await call({ query: "Private reported search" }, "search", verification)
    expect(JSON.parse(report!)).toMatchObject({
      calls: [{ tool: "search", outcome: "denied", failureReason: "permission" }],
      saved: [],
    })
    expect(report).not.toContain("Private")
    await call({ name: "private-missing" }, readSkill, verification)
    expect(JSON.parse(report!)).toMatchObject({
      calls: [{ tool: readSkill, operation: "skills.read_named", outcome: "denied", failureReason: "permission" }],
      saved: [],
    })
    identity.team!.joinPending = true
    for (const [tool, input] of [
      ["search", { query: "Private search" }],
      ["fetch", { id: "Private document" }],
    ] as const) {
      expect((await call(input, tool, verification)).result.isError).toBe(true)
      expect(JSON.parse(report!)).toMatchObject({
        calls: [{ tool, outcome: "denied", failureReason: "approval_pending" }],
        saved: [],
      })
      expect(report).not.toContain("Private")
    }
    await flushAnalytics()
    expect(events).toHaveLength(sent)
  })
  test("names an MCP request's revision only when Worktable serves it", () => {
    const identity = ownerIdentity()
    identity.principal = {
      id: "workos:user_analytics",
      type: "human",
      displayName: "Private name",
    }
    const named = (version: string) =>
      requestAnalyticsContext(
        new Request("https://app.worktable.cloud/api/mcp", {
          headers: {
            [GATEWAY_HEADER]: "gateway_test",
            [ACTOR_HEADERS.ID]: identity.principal.id,
            [ACTOR_HEADERS.TYPE]: "human",
            [ACTOR_HEADERS.NAME]: "Private name",
            [ANALYTICS_HEADER]: JSON.stringify(grant()),
            "mcp-protocol-version": version,
          },
        }),
        identity
      )?.protocolVersion
    // The stateless revision Claude and Codex send, and an earlier one.
    expect(named("2026-07-28")).toBe("2026-07-28")
    expect(named("2025-06-18")).toBe("2025-06-18")
    // The header is the client's, so nothing else reaches analytics.
    expect(named("2099-01-01")).toBeUndefined()
    expect(named("Private client text")).toBeUndefined()
    process.env["WORKTABLE_MCP_MODERN"] = "0"
    expect(named("2026-07-28")).toBeUndefined()
    expect(named("2025-06-18")).toBe("2025-06-18")
  })
  test("keeps collaborative saves out of person profiles and rejects spoofed actor grants", async () => {
    withAnalyticsContext(
      {
        contributors: [
          grant(),
          {
            ...grant(),
            distinctId: "workos:user_other",
            consentSubject: "user_other",
          },
        ],
      },
      () => captureWorkSaved("document")
    )
    await flushAnalytics()
    expect(events).toHaveLength(1)
    expect(events[0]!.properties).toMatchObject({
      actor_type: "multiple",
      $process_person_profile: false,
    })
    expect(events[0]!.distinct_id).toMatch(/^commit:/)
    const identity = ownerIdentity()
    identity.principal = {
      id: "workos:user_analytics",
      type: "human",
      displayName: "Private name",
    }
    const headers = new Headers({
      [GATEWAY_HEADER]: "gateway_test",
      [ACTOR_HEADERS.ID]: identity.principal.id,
      [ACTOR_HEADERS.TYPE]: "human",
      [ACTOR_HEADERS.NAME]: "Private name",
      [ANALYTICS_HEADER]: JSON.stringify(grant()),
    })
    expect(
      requestAnalyticsContext(
        new Request("https://app.worktable.cloud/api", { headers }),
        identity
      )
    ).not.toBeNull()
    // The gateway issues a grant for a full minute by its own clock; a
    // Worktable whose clock runs minutes behind still accepts it, and only a
    // grant meant to last far longer is refused.
    for (const [lead, accepted] of [[60_000, true], [60_000 + 445_000, true], [60 * 60_000, false]] as const) {
      const skewed = new Headers(headers)
      skewed.set(ANALYTICS_HEADER, JSON.stringify({ ...grant(), expiresAt: Date.now() + lead }))
      expect(requestAnalyticsContext(new Request("https://app.worktable.cloud/api", { headers: skewed }), identity) !== null).toBe(accepted)
    }
    identity.team = { worktableId: "local-worktable", memberId: "member", userId: "local-user" }
    identity.principal = { ...identity.principal, id: "human:local-actor" }
    // Local provenance alone cannot establish the consenting Cloud person.
    expect(requestAnalyticsContext(new Request("https://app.worktable.cloud/api", { headers }), identity)).toBeNull()
    identity.cloudIdentity = cloudProof
    expect(requestAnalyticsContext(new Request("https://app.worktable.cloud/api", { headers }), identity)).not.toBeNull()
    identity.cloudIdentity = { ...cloudProof, subject: "user_other" }
    expect(requestAnalyticsContext(new Request("https://app.worktable.cloud/api", { headers }), identity)).toBeNull()
    identity.cloudIdentity = cloudProof
    headers.set(
      ANALYTICS_HEADER,
      JSON.stringify({ ...grant(), distinctId: "workos:other" })
    )
    expect(
      requestAnalyticsContext(
        new Request("https://app.worktable.cloud/api", { headers }),
        identity
      )
    ).toBeNull()
  })
})

test("hosted app pages leave counting the visit to the gateway", () => {
  const page = () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html; charset=utf-8" } })
  expect(countedByGateway(page()).headers.get("x-worktable-product-opened")).toBe("gateway")
  expect(countedByGateway(Response.json({})).headers.has("x-worktable-product-opened")).toBe(false)
  process.env.WORKTABLE_HOSTED = "0"
  expect(countedByGateway(page()).headers.has("x-worktable-product-opened")).toBe(false)
})

test("someone who isn't a member is told which account was refused and isn't counted as opening the app", async () => {
  process.env[ENV.OWNER_SUBJECT] = "user_analytics"
  process.env[ENV.AUTH_SERVER_URL] = cloudProof.issuer
  process.env[ENV.RESOURCE_URL] = `${publicOrigin}/api/mcp`
  process.env[ENV.BROWSER_ASSERTION_KEYRING] = JSON.stringify([
    { kid: "v1", secret: assertionSecret, state: "signing" },
  ])
  await resolveVerifiedCloudMember(publicOrigin, cloudProof)
  const visitor = { ...cloudProof, subject: "user_visitor", email: "visitor@example.test", name: "Visitor" }
  const facts = async (proof: typeof cloudProof) =>
    readBootFacts(
      new Request(`${publicOrigin}/`, { headers: await hostedHeaders("/", "GET", false, proof) }),
      BOOT_FACTS_MARKER,
      "build-1"
    )
  expect(await facts(cloudProof)).toMatchObject({ build: "build-1" })
  expect(await facts(visitor)).toBe("no-access")

  runtime = startServer(0, "127.0.0.1")
  const refused = await fetch(`http://127.0.0.1:${runtime!.port}/api/workspace`, {
    headers: await hostedHeaders("/api/workspace", "GET", false, visitor),
  })
  expect(refused.status).toBe(403)
  expect(await refused.json()).toMatchObject({ code: "MEMBERSHIP_REQUIRED", email: "visitor@example.test" })
})

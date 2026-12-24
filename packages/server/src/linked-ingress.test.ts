import {
  LinkGrantSchema,
  defaultSharingPolicy,
  permissionGroupsForLevel,
} from "@worktable/types"
import { afterEach, beforeEach, expect, it } from "bun:test"
import { mkdir, mkdtemp, open, readdir, rm, stat, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import fc from "fast-check"
import {
  HOSTED_OAUTH_SCOPES,
  LinkedHostReply,
  ANALYTICS_REPORT_HEADER,
  LINKED_ASSERTION_HEADER,
  LINKED_ASSERTION_ISSUER,
  LINKED_ASSERTION_TYPE,
  LINKED_ASSERTION_TTL_SECONDS,
  LINKED_FILE_SIZE_HEADER,
  LINKED_REQUEST_MAX_BYTES,
  VISITOR_HEADERS,
  type ShareVisitor,
  type LinkedMcpHeaders,
  type LinkedRequestGrant,
  type LinkedDestinationBinding,
} from "@worktable/hosted-contract"
import { createHash } from "node:crypto"
import { SignJWT } from "jose"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { readThread } from "./thread-store.ts"
import { newInvite } from "./thread-guests.ts"
import { saveInvite, secret } from "./thread-guest-store.ts"
import { visitorCommentNamespace } from "./visitor-comment-access.ts"
import { createToken, verifyToken } from "./token-store.ts"
import {
  findParticipant,
  participantKey,
  resolveParticipant,
} from "./participant-store.ts"
import { localSpaceLimitForKey } from "./local-agent-spaces.ts"
import { cloudTaskFor, saveCloudTask } from "./cloud-task-store.ts"
import { rotateWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import { hashSharePassword } from "./share-link-credentials.ts"
import {
  closeShareLinkStores,
  createShareLink,
  ensureShareUnlockSecret,
  revokeShareLink,
  shortCodeForShareToken,
  saveSharingPolicy,
} from "./share-links-store.ts"
import { useResolvedDocumentHandle } from "./document-query.ts"
import { resetPanelBuildForTests } from "./mcp/panel/page.ts"
import { endPanelSessions } from "./mcp/panel/sockets.ts"
import { setLinkedSharing } from "./linked-sharing.ts"
import { createLinkedIngress } from "./linked-ingress.ts"
import { receiveUploadPiece } from "./linked-file-links.ts"
import { issueFileTicket } from "./file-tickets.ts"
import { withStagedUpload, writeUploadedFile } from "./file-uploads.ts"
import { stagingDirectory } from "./staged-file.ts"
import { FILE_VERSION_MAX_BYTES } from "./file-limits.ts"
import { noteSpaceChanged } from "./workspace-read-model.ts"
import {
  createAgentCredential,
  listAgentConnections,
  updateAgentConnection,
} from "./agent-connection-store.ts"
import { disconnectLink } from "./linked-runtime.ts"
import {
  readGrokBotCandidates,
  readGrokBots,
  saveGrokBot,
  updateGrokBot,
  removeGrokBot,
} from "./grok-bot-store.ts"
import { pendingList } from "./pending-list.ts"
import { postThreadMessage } from "./thread-service.ts"
import { drainWorkspaceChanges } from "./workspace-events.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import {
  createDocumentShareIfEligible,
  stopDocumentShare,
} from "./share-store.ts"
import { readDoc, readSpace, writeSpace, writeDoc } from "./store.ts"
import { closeVisitorCommentStores } from "./visitor-comment-store.ts"
import {
  setWorkspaceRootOverride,
  ensureWorkspaceManifest,
} from "./workspace.ts"
import {
  resetWorkspaceRequestLifecycleForTests,
  stopWorkspaceRequestAdmissionAndDrain,
  resumeWorkspaceRequestAdmission,
} from "./workspace-request-lifecycle.ts"

// Public server fixtures speak the contract without importing the private gateway.
async function createLinkedRequest(options: {
  origin: string
  key: Uint8Array
  binding: LinkedDestinationBinding
  grant: LinkedRequestGrant
  method: string
  path: string
  body?: Uint8Array
}): Promise<Request> {
  const body = options.body ?? new Uint8Array()
  const assertion = await new SignJWT({
    request: {
      binding: options.binding,
      grant: options.grant,
      method: options.method,
      path: options.path,
      bodyDigest: createHash("sha256").update(body).digest("hex"),
    },
  })
    .setProtectedHeader({ alg: "HS256", typ: LINKED_ASSERTION_TYPE })
    .setIssuer(LINKED_ASSERTION_ISSUER)
    .setAudience(options.binding.destinationId)
    .setIssuedAt()
    .setExpirationTime(`${LINKED_ASSERTION_TTL_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(options.key)
  return new Request(new URL(options.path, options.origin), {
    method: options.method,
    headers: {
      [LINKED_ASSERTION_HEADER]: assertion,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    ...(options.method === "POST" ? { body: new Uint8Array(body).buffer } : {}),
  })
}

let directory: string
let ingress: Awaited<ReturnType<typeof createLinkedIngress>>
let server: ReturnType<typeof Bun.serve>
const key = crypto.getRandomValues(new Uint8Array(32))
const grant = {
  kind: "mcp" as const,
  principalId: "oauth:test:user_owner",
  displayName: "Test connector",
  scopes: HOSTED_OAUTH_SCOPES,
}

function newIngress(scopes = ["docs:read", "docs:write", "spaces:read"]) {
  const reply = LinkedHostReply.parse({
    state: "linked",
    publicOrigin: "https://app.example.test",
    sharingEnabled: false,
  })
  return createLinkedIngress({
    key,
    binding: {
      installationId: "installation_one",
      destinationId: "a".repeat(32),
      ownerSubject: "user_owner",
      generation: 1,
    },
    scopes,
    publicOrigin: reply.publicOrigin,
    shareOrigin: reply.sharingEnabled ? reply.shareOrigin : undefined,
  })
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "worktable-linked-"))
  setAppDirOverride(join(directory, "app"))
  setWorkspaceRootOverride(join(directory, "workspace"))
  ensureWorkspaceManifest()
  resetWorkspaceRequestLifecycleForTests()
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "space",
    name: "Space",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
  ingress = await newIngress()
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: ingress.fetch })
})

afterEach(async () => {
  delete process.env["WORKTABLE_MCP_PREVIEW"]
  delete process.env["WORKTABLE_SHARED_THREADS"]
  await server?.stop(true)
  await drainWorkspaceChanges()
  closeVisitorCommentStores()
  resetWorkspaceRequestLifecycleForTests()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(directory, { recursive: true, force: true })
})

async function mcpRequest(
  binding = ingress.binding,
  scopes = grant.scopes,
  docPath = "plan"
) {
  return createLinkedRequest({
    origin: server.url.origin,
    key,
    binding,
    grant: { ...grant, scopes },
    method: "POST",
    path: "/api/mcp",
    body: new TextEncoder().encode(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "worktable_docs_write",
          arguments: {
            request: {
              action: "write",
              lifetime: "durable",
              spaceId: "space",
              docPath,
              content: "# Local document",
            },
          },
        },
      })
    ),
  })
}

it("keeps the legacy Grok identity and routes additional accounts with the same client label independently", async () => {
  const botIngress = await newIngress([...HOSTED_OAUTH_SCOPES])
  const claim = async (principalId: string) => {
    const response = await botIngress.fetch(
      await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: botIngress.binding,
        grant: { ...grant, principalId, displayName: "Cursor" },
        method: "POST",
        path: "/api/mcp",
        body: new TextEncoder().encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "worktable_thread_delivery",
              arguments: {
                request: {
                  action: "claim",
                  waitSeconds: 0,
                  threadLocationVersion: 2,
                },
              },
            },
          })
        ),
      })
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.result.isError).not.toBe(true)
    return body.result.structuredContent.delivery
  }
  const firstId = "oauth:grok:account-one"
  const secondId = "oauth:grok:account-two"
  expect(await claim(firstId)).toBeNull()
  const configure = async (id: string, name: string) => {
    const candidate = (await readGrokBotCandidates()).find((c) => c.id === id)!
    await saveGrokBot(
      {
        connectionId: id,
        principalId: id,
        participantId: candidate.participantId,
        participantKey: candidate.participantKey,
        wakeMethod: "email",
        emailAddress: `${name.toLowerCase()}@mail.grokbot.com`,
        webhookUrl: "",
        webhookKey: "",
        enabled: true,
        executionMinutes: 30,
      },
      name
    )
    const connection = (await readGrokBots()).find(
      (c) => c.connectionId === id
    )!
    await updateGrokBot(connection, { verifiedAt: new Date().toISOString() })
    return connection
  }
  const first = await configure(firstId, "Comet")
  expect(first.participantKey).toBe("agent:Cursor")
  expect(await claim(secondId)).toBeNull()
  const second = await configure(secondId, "Orbit")
  expect(second.participantId).not.toBe(first.participantId)
  const owner = {
    agent: null,
    scopes: ["*"],
    principal: { id: "owner", type: "human" as const, displayName: "Owner" },
  }
  const assign = (to: string, body: string) =>
    postThreadMessage(owner, {
      location: { kind: "worktable" },
      to,
      body,
      idempotencyKey: body,
      expectsReply: true,
    })
  const a = await assign(first.participantId, "For Comet")
  const b = await assign(second.participantId, "For Orbit")
  expect(await claim(secondId)).toMatchObject({ messageId: b.messageId })
  expect(await claim(firstId)).toMatchObject({ messageId: a.messageId })
  expect((await readGrokBotCandidates()).map((c) => c.displayName)).toEqual(
    expect.arrayContaining(["Comet", "Orbit"])
  )
  await removeGrokBot(secondId)
  expect(await claim(secondId)).toBeNull()
  expect(
    (await readGrokBots()).find((c) => c.connectionId === firstId)
      ?.participantId
  ).toBe(first.participantId)
})

it("serves real MCP writes and read-only shares through a separate socket, with no implicit owner access", async () => {
  expect(
    (
      await fetch(new URL("/api/mcp", server.url), {
        method: "POST",
        body: "{}",
      })
    ).status
  ).toBe(403)
  const health = await createLinkedRequest({
    origin: server.url.origin,
    key,
    binding: ingress.binding,
    grant: { kind: "health" },
    method: "GET",
    path: "/linked/health",
  })
  expect(await (await fetch(health)).json()).toEqual({ ready: true })
  expect(
    (
      await fetch(
        await createLinkedRequest({
          origin: server.url.origin,
          key,
          binding: ingress.binding,
          grant: { kind: "health" },
          method: "POST",
          path: "/api/mcp",
          body: new Uint8Array(),
        })
      )
    ).status
  ).toBe(403)
  const request = await mcpRequest()
  const replay = request.clone()
  const replayAfterSharing = request.clone()
  const response = await fetch(request)
  expect(response.status).toBe(200)
  const envelope = await response.json()
  expect(envelope.error).toBeUndefined()
  expect(envelope.result.isError).not.toBe(true)
  expect((await readDoc("space", "plan")).data).toContain("Local document")
  expect((await fetch(replay)).status).toBe(403)
  const read = await fetch(
    await createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant,
      method: "POST",
      path: "/api/mcp",
      body: new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "worktable_docs_read",
            arguments: {
              request: { action: "read", spaceId: "space", docPath: "plan" },
            },
          },
        })
      ),
    })
  )
  const document = (await read.json()).result.structuredContent
  expect(document.content).toContain("Local document")
  // The connector shows once among this Worktable's agents, managed on
  // Cloud, which holds its sign-in.
  expect(
    (await listAgentConnections()).filter((connection) => connection.link)
  ).toMatchObject([
    {
      displayName: "Test connector",
      authKind: "oauth",
      access: null,
      link: { manageUrl: expect.stringMatching(/^https:\/\/.+\/linked/) },
    },
  ])
  const citation = new URL(document.urlToSendInChat)
  expect(citation.pathname).toBe(
    `/linked/open/${ingress.binding.destinationId}`
  )
  // Cloud sends the owner on to the Doc at the device's own address.
  expect(citation.searchParams.get("to")).toBe("/spaces/space/documents/plan")
  const createdSpace = await fetch(
    await createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant,
      method: "POST",
      path: "/api/mcp",
      body: new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "worktable_spaces",
            arguments: {
              request: { action: "create", name: "Attributed space" },
            },
          },
        })
      ),
    })
  )
  const spaceId = (await createdSpace.json()).result.structuredContent.spaceId
  expect((await readSpace(spaceId)).data?.createdBy).toBe(grant.principalId)

  const artifact = {
    kind: "doc" as const,
    spaceId: "space",
    artifactKey: "plan",
  }
  const share = await createDocumentShareIfEligible(artifact, async () => true)
  if (!share) throw new Error("Share not created")
  const shareRequest = () =>
    createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant: { kind: "share", capability: share.token },
      method: "GET",
      path: "/public/share",
    })
  // MCP works above without either share origin; even a valid share stays disabled.
  expect((await fetch(await shareRequest())).status).toBe(404)
  expect(
    LinkedHostReply.safeParse({
      state: "linked",
      publicOrigin: "https://app.example.test",
      sharingEnabled: true,
    }).success
  ).toBe(false)
  const sharingReply = LinkedHostReply.parse({
    state: "linked",
    publicOrigin: "https://app.example.test",
    sharingEnabled: true,
    shareOrigin: "https://staging.share.worktable.cloud",
    htmlShareOrigin: "https://staging.html.worktable-usercontent.com",
  })
  ingress.setSharingOrigin(
    sharingReply.sharingEnabled ? sharingReply.shareOrigin : null
  )
  // Updating sharing must retain this boot's replay fence.
  expect((await fetch(replayAfterSharing)).status).toBe(403)
  const shared = await fetch(await shareRequest())
  expect(shared.status).toBe(200)
  expect((await shared.json()).projectionHtml).toContain("Local document")
  ingress.setSharingOrigin(null)
  expect((await fetch(await shareRequest())).status).toBe(404)
  ingress.setSharingOrigin("https://staging.share.worktable.cloud")
  expect((await fetch(await shareRequest())).status).toBe(200)
  await stopDocumentShare(artifact)
  expect((await fetch(await shareRequest())).status).toBe(404)

  await createHtmlDocument({
    spaceId: "space",
    explicitId: "html-proof",
    name: "HTML proof",
    html: "<h1>Local HTML</h1><script>alert(1)</script>",
    createdBy: "test",
    permissions: {
      network: false,
      records: {},
      state: { read: false, write: false },
    },
    versionSource: "test",
    versionUpdatedBy: "test",
  })
  const html = await createDocumentShareIfEligible(
    { kind: "html", spaceId: "space", artifactKey: "html-proof" },
    async () => true
  )
  if (!html) throw new Error("HTML share not created")
  const htmlRequest = (capability: string, path: string) =>
    createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant: { kind: "share", capability },
      method: "GET",
      path,
    })
  // The frame opens with the ticket its page carries, never the link itself.
  // Boot makes the secret that signs it before moving legacy links.
  ensureShareUnlockSecret()
  const outer = await fetch(await htmlRequest(html.token, "/public/share"))
  expect(outer.status).toBe(200)
  const { contentTicket } = (await outer.json()) as { contentTicket: string }
  expect(
    (await fetch(await htmlRequest(html.token, "/public/share/content"))).status
  ).toBe(404)
  const content = await fetch(
    await htmlRequest(contentTicket, "/public/share/content")
  )
  const markup = await content.text()
  expect(content.status).toBe(200)
  expect(markup).toContain("Local HTML")
  expect(markup).not.toContain("<script")
  expect(content.headers.get("Content-Security-Policy")).toContain(
    "script-src 'none'"
  )
  const crossPurpose = await htmlRequest(html.token, "/public/share/content")
  expect(
    (
      await fetch(
        new Request(new URL("/api/mcp", server.url), {
          method: "POST",
          headers: crossPurpose.headers,
          body: "{}",
        })
      )
    ).status
  ).toBe(403)
  // Unlinking ends its way in, so it is no longer listed.
  await disconnectLink()
  expect(
    (await listAgentConnections()).filter((connection) => connection.link)
  ).toEqual([])
}, 20_000)

it("reports a linked agent's calls and saves on its answer only under a grant Cloud signed", async () => {
  const write = (docPath: string, analytics?: LinkedRequestGrant) =>
    createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant: analytics ?? grant,
      method: "POST",
      path: "/api/mcp",
      body: new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "worktable_docs_write",
            arguments: {
              request: { action: "write", lifetime: "durable", spaceId: "space", docPath, content: "# Local document" },
            },
          },
        })
      ),
    })
  const unmeasured = await fetch(await write("plain"))
  expect(unmeasured.status).toBe(200)
  expect(unmeasured.headers.get(ANALYTICS_REPORT_HEADER)).toBeNull()

  const signed = {
    ...grant,
    analytics: {
      distinctId: `${grant.principalId}:worktable:wl_${"a".repeat(32)}`,
      consentSubject: "user_owner",
      actorType: "agent" as const,
      expiresAt: Date.now() + 60_000,
      surface: "mcp" as const,
      client: "chatgpt" as const,
      sender: "gateway" as const,
    },
  }
  const measured = await fetch(await write("measured", signed))
  expect(measured.status).toBe(200)
  expect((await measured.json()).result.isError).not.toBe(true)
  expect(JSON.parse(measured.headers.get(ANALYTICS_REPORT_HEADER) ?? "null")).toMatchObject({
    calls: [{ tool: "worktable_docs_write", operation: "docs.write", outcome: "success" }],
    saved: ["document"],
  })

  // An expired grant measures nothing; the call itself still succeeds.
  const stale = await fetch(
    await write("stale", { ...signed, analytics: { ...signed.analytics, expiresAt: Date.now() - 60 * 60_000 } })
  )
  expect(stale.status).toBe(200)
  expect(stale.headers.get(ANALYTICS_REPORT_HEADER)).toBeNull()
})

it("rejects any changed destination binding and altered request body before filesystem mutation", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(
        "installationId",
        "destinationId",
        "ownerSubject",
        "workspaceEpoch",
        "generation",
        "bootNonce"
      ),
      fc.uuid(),
      async (field, replacement) => {
        const binding: LinkedDestinationBinding = {
          ...ingress.binding,
          [field]: field === "generation" ? 2 : replacement,
        }
        expect((await fetch(await mcpRequest(binding))).status).toBe(403)
      }
    ),
    { numRuns: 36 }
  )
  const original = await mcpRequest()
  expect(
    (
      await fetch(
        new Request(original.url, {
          method: "POST",
          headers: original.headers,
          body: "{}",
        })
      )
    ).status
  ).toBe(403)
  expect((await readDoc("space", "plan")).data).toBeNull()
})

it("keeps agent permissions bounded and fences revoked, replaced and draining workspaces", async () => {
  const restricted = await fetch(
    await mcpRequest(ingress.binding, ["docs:read"])
  )
  const envelope = await restricted.json()
  expect(
    envelope.result?.isError === true || envelope.error !== undefined
  ).toBe(true)
  expect((await readDoc("space", "plan")).data).toBeNull()
  await stopWorkspaceRequestAdmissionAndDrain()
  expect((await fetch(await mcpRequest())).status).toBe(503)
  resumeWorkspaceRequestAdmission()
  expect((await fetch(await mcpRequest())).status).toBe(200)
  const oldBootRequest = await mcpRequest()
  ingress.revoke()
  expect((await fetch(await mcpRequest())).status).toBe(403)
  ingress = await newIngress()
  server.reload({ fetch: ingress.fetch })
  expect((await fetch(oldBootRequest)).status).toBe(403)
  expect((await fetch(await mcpRequest())).status).toBe(200)
  await rotateWorkspaceCollaborationEpoch()
  expect((await fetch(await mcpRequest())).status).toBe(403)
})

it("serves MCP 2026-07-28, events included, only with the client's MCP headers Cloud signed", async () => {
  // Held behind the MCP preview.
  process.env["WORKTABLE_MCP_PREVIEW"] = "1"
  const full = await newIngress([...HOSTED_OAUTH_SCOPES])
  const call = async (
    method: string,
    params: Record<string, unknown>,
    headers?: LinkedMcpHeaders
  ) => {
    const response = await full.fetch(
      await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: full.binding,
        grant: { ...grant, ...(headers ? { headers } : {}) },
        method: "POST",
        path: "/api/mcp",
        body: new TextEncoder().encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {
                  name: "chat",
                  version: "1",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          })
        ),
      })
    )
    return (await response.json()) as {
      result?: Record<string, unknown> & {
        capabilities?: Record<string, unknown>
      }
      error?: { code: number }
    }
  }
  const signed = (method: string, name?: string): LinkedMcpHeaders => ({
    protocolVersion: "2026-07-28",
    method,
    ...(name ? { name } : {}),
  })

  const discovered = await call(
    "server/discover",
    {},
    signed("server/discover")
  )
  expect(discovered.result?.capabilities).toMatchObject({ events: {} })
  const tool = await call(
    "tools/call",
    {
      name: "worktable_guidance",
      arguments: { request: { action: "format_spec" } },
    },
    signed("tools/call", "worktable_guidance")
  )
  expect(tool.result?.resultType).toBe("complete")
  // Subscribing reaches events, as this agent: the callback fails its check.
  const subscribed = await call(
    "events/subscribe",
    {
      name: "item.sent_to_you",
      delivery: {
        mode: "webhook",
        url: "https://127.0.0.1/cb",
        secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,
      },
    },
    signed("events/subscribe")
  )
  expect(subscribed.error?.code).toBe(-32015)
  // A gateway that doesn't sign them gets the earlier revisions, as before.
  const unsigned = await call("server/discover", {})
  expect(unsigned.result?.capabilities?.events).toBeUndefined()
  // It doesn't wait on the preview; with MCP 2026-07-28 off, signed headers
  // change nothing.
  delete process.env["WORKTABLE_MCP_PREVIEW"]
  const released = await call(
    "server/discover",
    {},
    signed("server/discover")
  )
  expect(released.result?.capabilities?.events).toBeDefined()
  process.env["WORKTABLE_MCP_MODERN"] = "0"
  const off = await call("server/discover", {}, signed("server/discover"))
  delete process.env["WORKTABLE_MCP_MODERN"]
  expect(off.result?.capabilities?.events).toBeUndefined()
  // Let the pending list a tool result reads finish before cleanup.
  await pendingList()
})

it("carries password unlocks and frame tickets over authenticated Link requests", async () => {
  try {
    ingress.setSharingOrigin("https://share.example.test")
    setLinkedSharing({
      workspaceId: `d-${ingress.binding.destinationId}`,
      shareOrigin: "https://share.example.test",
      htmlShareOrigin: "https://html.example.test",
      shareName: "d3m0",
    })
    await createHtmlDocument({
      spaceId: "space",
      explicitId: "protected",
      name: "Protected",
      html: "<h1>Protected report</h1>",
      createdBy: "test",
      permissions: {
        network: false,
        records: {},
        state: { read: false, write: false },
      },
      versionSource: "test",
      versionUpdatedBy: "test",
    })
    const documentId = (await useResolvedDocumentHandle(
      { spaceId: "space", path: "protected", materializeIdentity: true },
      (handle) => handle.documentId
    )) as string
    const password = "test-only password"
    const { token, link } = createShareLink({
      workspaceEpoch: ingress.binding.workspaceEpoch,
      spaceId: "space",
      documentId,
      kind: "html",
      label: "",
      level: "view",
      createdBy: { id: "local:owner", name: "Owner" },
      expiresAt: null,
      issueShortCode: true,
      passwordHash: await hashSharePassword(password),
      comments: {
        acceptComments: true,
      },
    })
    const request = async (
      path: string,
      capability = token,
      unlock?: string,
      value?: string
    ) =>
      fetch(
        await createLinkedRequest({
          origin: server.url.origin,
          key,
          binding: ingress.binding,
          grant: { kind: "share", capability, ...(unlock ? { unlock } : {}) },
          method: value === undefined ? "GET" : "POST",
          path,
          ...(value === undefined
            ? {}
            : {
                body: new TextEncoder().encode(
                  JSON.stringify({ password: value })
                ),
              }),
        })
      )
    const short = async (method = "POST", path = "/public/share/short") =>
      fetch(await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: { kind: "share-code", code: shortCodeForShareToken(token) },
        method,
        path,
      }))
    const resolved = await short()
    expect(resolved.status).toBe(200)
    expect(await resolved.json()).toEqual({
      url: `https://share.example.test/s/d-${ingress.binding.destinationId}/${token}`,
    })
    expect((await short("GET")).status).toBe(403)
    expect((await short("POST", "/public/share/unlock")).status).toBe(403)
    expect((await request("/public/share")).status).toBe(401)
    expect(
      (await request("/public/share/unlock", token, undefined, "wrong")).status
    ).toBe(401)
    const unlocked = await request(
      "/public/share/unlock",
      token,
      undefined,
      password
    )
    expect(unlocked.status).toBe(200)
    const { ticket } = await unlocked.json()
    const projection = await request("/public/share", token, ticket)
    expect(projection.status).toBe(200)
    const { contentTicket } = await projection.json()
    expect(contentTicket).not.toContain(token)
    const content = await request("/public/share/content", contentTicket)
    expect(content.status).toBe(200)
    expect(await content.text()).toContain("Protected report")
    expect((await request("/public/share/content", ticket)).status).toBe(404)
    // A frame never opens with the link itself, unlocked or not.
    expect((await request("/public/share/content")).status).toBe(404)
    expect((await request("/public/share/content", token, ticket)).status).toBe(
      404
    )
    revokeShareLink(link.id, "local:owner")
    expect((await request("/public/share/content", contentTicket)).status).toBe(
      404
    )
  } finally {
    setLinkedSharing(null)
    closeShareLinkStores()
  }
}, 20_000)

it("delivers a guest's scoped view through Link only while sharing is enabled", async () => {
  process.env["WORKTABLE_SHARED_THREADS"] = "1"
  const owner = ownerIdentity()
  const location = { kind: "space", spaceId: "space" } as const
  const { token } = await createToken({ scopes: ["threads:*"], agent: "test" })
  const agent = await resolveParticipant((await verifyToken(token))!)
  const { threadId } = await postThreadMessage(owner, {
    location,
    to: agent.participant.id,
    body: "private history",
    expectsReply: false,
    idempotencyKey: "start",
  })
  const invitation = newInvite(
    await readThread(location, threadId),
    owner,
    {
      access: "view",
      review: "both",
      agents: [],
      approveJoin: false,
      expiresAt: Date.now() + 60000,
    },
    false,
    "Guest introduction"
  )
  const capability = secret()
  await saveInvite(await visitorCommentNamespace(), invitation, capability)
  const device = secret()
  const request = async (op: string) =>
    fetch(
      await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: { kind: "share", capability },
        method: "POST",
        path: "/public/share/thread",
        body: new TextEncoder().encode(
          JSON.stringify({ op, device, name: "Visitor" })
        ),
      })
    )
  expect((await request("read")).ok).toBe(false)
  ingress.setSharingOrigin("https://share.example.test")
  const joined = await request("join")
  expect(joined.status).toBe(200)
  const text = await joined.text()
  expect(text).toContain("Guest introduction")
  expect(text).not.toContain("private history")
  expect((await request("post")).ok).toBe(false)
  ingress.setSharingOrigin(null)
  expect((await request("read")).ok).toBe(false)
}, 30000)

it("carries only signed visitor authority to comments and isolates each visitor", async () => {
  try {
    ingress.setSharingOrigin("https://share.example.test")
    saveSharingPolicy(
      { ...defaultSharingPolicy(), levels: ["view", "comment"] },
      "local:owner"
    )
    await writeDoc("space", "feedback", "# Feedback")
    const documentId = await useResolvedDocumentHandle(
      { spaceId: "space", path: "feedback", materializeIdentity: true },
      (handle) => handle.documentId
    )
    if (typeof documentId !== "string")
      throw new Error("Expected a durable document")
    const { token, link } = createShareLink({
      workspaceEpoch: ingress.binding.workspaceEpoch,
      spaceId: "space",
      documentId,
      kind: "doc",
      level: "comment",
      label: "Feedback",
      createdBy: { id: "local:owner", name: "Owner" },
      expiresAt: null,
      comments: {
        acceptComments: true,
      },
    })
    const visitor: ShareVisitor = {
      verified: true,
      key: "a".repeat(64),
      client: "b".repeat(32),
    }
    const payload = new TextEncoder().encode(
      JSON.stringify({
        name: "Visitor",
        body: "SIGNED_VISITOR_FEEDBACK",
        requestId: "request01",
      })
    )
    const signed = (
      method: string,
      authority: ShareVisitor | undefined,
      path = "/public/share/comments",
      body = payload,
      commentCursor?: string
    ) =>
      createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: {
          kind: "share",
          capability: token,
          ...(authority ? { visitor: authority } : {}),
          ...(commentCursor === undefined ? {} : { commentCursor }),
        },
        method,
        path,
        body: method === "POST" ? body : undefined,
      })
    // Incoming headers never augment the signed authority, even for a valid envelope.
    const forged = await signed("POST", { verified: false, key: visitor.key })
    forged.headers.set(VISITOR_HEADERS.VERIFIED, "1")
    forged.headers.set(VISITOR_HEADERS.CLIENT, visitor.client!)
    expect((await fetch(forged)).status).toBe(403)
    expect(
      (await fetch(await signed("POST", { verified: true, key: visitor.key })))
        .status
    ).toBe(403)
    expect((await fetch(await signed("GET", undefined))).status).toBe(403)
    expect(
      (await fetch(await signed("GET", visitor, "/public/share"))).status
    ).toBe(403)
    expect(
      (
        await fetch(
          await signed(
            "POST",
            visitor,
            undefined,
            new Uint8Array(16 * 1024 + 1)
          )
        )
      ).status
    ).toBe(403)
    const posted = await fetch(await signed("POST", visitor))
    expect(posted.status).toBe(201)
    const receipt = await posted.json()
    const own = await fetch(
      await signed("GET", { verified: false, key: visitor.key })
    )
    expect(own.status).toBe(200)
    expect((await own.json()).comments).toMatchObject([
      { body: "SIGNED_VISITOR_FEEDBACK", mine: true },
    ])
    const other = await fetch(
      await signed("GET", { verified: false, key: "c".repeat(64) })
    )
    expect((await other.json()).comments).toEqual([])
    // This binary names no comment pages, so a signed cursor is refused.
    const cursor = Buffer.from(
      JSON.stringify({
        receivedAt: Date.parse(receipt.receivedAt),
        id: receipt.id,
        scope: "s".repeat(43),
      })
    ).toString("base64url")
    for (const request of [
      await signed(
        "GET",
        { verified: false, key: visitor.key },
        undefined,
        undefined,
        cursor
      ),
      await signed("POST", visitor, undefined, undefined, cursor),
      await signed("GET", undefined, "/public/share", undefined, cursor),
    ])
      expect((await fetch(request)).status).toBe(403)
    const expanded = new TextEncoder().encode(
      JSON.stringify({
        name: "Visitor",
        body: "\u0001".repeat(1500) + "SIGNED_ESCAPED_COMMENT",
        requestId: "request_expanded",
      })
    )
    expect(expanded.byteLength).toBeGreaterThan(8192)
    expect(
      (await fetch(await signed("POST", visitor, undefined, expanded))).status
    ).toBe(201)
    revokeShareLink(link.id, "local:owner")
    expect((await fetch(await signed("GET", visitor))).status).toBe(404)
  } finally {
    closeShareLinkStores()
  }
}, 20_000)

it("carries bounded live bridge calls and reserves MCP capacity while share bodies are held", async () => {
  const closeBodies: Array<() => void> = []
  const held: Promise<Response>[] = []
  try {
    ingress.setSharingOrigin("https://share.example.test")
    saveSharingPolicy(
      { ...defaultSharingPolicy(), liveLinks: true },
      "local:owner"
    )
    await createHtmlDocument({
      spaceId: "space",
      explicitId: "live",
      name: "Live",
      html: "<h1>Live report</h1>",
      createdBy: "test",
      versionSource: "test",
      versionUpdatedBy: "test",
    })
    const documentId = (await useResolvedDocumentHandle(
      { spaceId: "space", path: "live", materializeIdentity: true },
      (handle) => handle.documentId
    )) as string
    const { token } = createShareLink({
      workspaceEpoch: ingress.binding.workspaceEpoch,
      spaceId: "space",
      documentId,
      kind: "html",
      label: "",
      level: "view",
      createdBy: { id: "local:owner", name: "Owner" },
      expiresAt: null,
      comments: {
        acceptComments: true,
      },
      grant: LinkGrantSchema.parse({ version: 1 }),
    })
    const body = new TextEncoder().encode(JSON.stringify({ v: 1, op: "ping" }))
    const request = (value = body) =>
      createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: { kind: "share", capability: token },
        method: "POST",
        path: "/public/share/bridge",
        body: value,
      })
    expect(await (await fetch(await request())).json()).toEqual({
      ok: true,
      result: {},
    })
    const projection = await fetch(
      await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: { kind: "share", capability: token },
        method: "GET",
        path: "/public/share",
      })
    )
    expect(projection.status).toBe(200)
    const { contentTicket, live } = await projection.json()
    const frameRequest = (contentRevision?: string) =>
      createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: {
          kind: "share",
          capability: contentTicket,
          ...(contentRevision ? { contentRevision } : {}),
        },
        method: "GET",
        path: "/public/share/content",
      })
    const frame = await fetch(await frameRequest())
    expect(frame.status).toBe(200)
    expect(await frame.text()).toContain("Live report")
    expect((await fetch(await frameRequest(live.rev))).status).toBe(304)
    const wrongPath = await createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant: { kind: "share", capability: token, contentRevision: live.rev },
      method: "POST",
      path: "/public/share/bridge",
      body,
    })
    expect((await fetch(wrongPath)).status).toBe(403)
    const clientCall = await createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant: {
        kind: "share",
        capability: token,
        clientAddress: "a".repeat(32),
      },
      method: "POST",
      path: "/public/share/bridge",
      body,
    })
    expect((await fetch(clientCall)).status).toBe(200)
    const forbiddenRead = await createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant: { kind: "share", capability: token },
      method: "POST",
      path: "/public/share/bridge",
      body: new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          op: "records.query",
          collection: "ungranted",
          query: {},
        })
      ),
    })
    const refused = await fetch(forbiddenRead)
    expect(refused.status).toBe(403)
    expect((await refused.json()).error.code).toBe("LINK_FORBIDDEN")
    expect(
      (await fetch(await request(new Uint8Array(16 * 1024 + 1)))).status
    ).toBe(403)
    for (let index = 0; index < 6; index++) {
      const signed = await request()
      const slow = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(body)
          closeBodies.push(() => {
            try {
              controller.close()
            } catch {
              /* A response can already have cancelled the upload. */
            }
          })
        },
      })
      held.push(fetch(new Request(signed, { body: slow })))
    }
    let overloaded: Response | undefined
    for (let attempt = 0; attempt < 50; attempt++) {
      overloaded = await fetch(await request())
      if (overloaded.status === 429) break
      await overloaded.body?.cancel()
      // test-policy: external-readiness-backoff. Wait for the six real socket uploads to reach admission.
      await Bun.sleep(5)
    }
    expect(overloaded?.status).toBe(429)
    expect(overloaded?.headers.get("Retry-After")).toBe("1")
    expect((await fetch(await mcpRequest())).status).toBe(200)
    expect((await readDoc("space", "plan")).data).not.toBeNull()
    closeBodies.forEach((close) => close())
    expect(
      (await Promise.all(held)).every((response) => response.status === 200)
    ).toBe(true)
    expect((await fetch(await request())).status).toBe(200)
  } finally {
    closeBodies.forEach((close) => close())
    await Promise.allSettled(held)
    closeShareLinkStores()
  }
}, 20_000)

it("keeps its slots for the work while panels in a chat app wait for changes", async () => {
  const panelDir = join(directory, "panel")
  await mkdir(join(panelDir, "modules"), { recursive: true })
  await writeFile(
    join(panelDir, "manifest.json"),
    JSON.stringify({ build: "b1", entry: "main.js", css: "main.css", modules: { "main.js": [] } })
  )
  await writeFile(join(panelDir, "main.css"), "")
  await writeFile(join(panelDir, "modules", "main.js"), "")
  process.env["WORKTABLE_PANEL_DIR"] = panelDir
  process.env["WORKTABLE_MCP_PREVIEW"] = "1"
  resetPanelBuildForTests()
  const panels = await newIngress([...HOSTED_OAUTH_SCOPES])
  const call = async (name: string, args: object) =>
    panels.fetch(
      await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: panels.binding,
        grant,
        method: "POST",
        path: "/api/mcp",
        body: new TextEncoder().encode(
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
        ),
      })
    )
  try {
    const shown = await (await call("worktable_show", {})).json()
    const { key: panelKey } = shown.result._meta["worktable/panel"]
    let answered = 0
    const waits: Promise<Response>[] = []
    // One more than the requests a device serves at once.
    for (let panel = 0; panel < 9; panel++) {
      waits.push(
        call("worktable_panel_listen", { key: panelKey, session: crypto.randomUUID(), ack: null }).then((response) => {
          answered++
          return response
        })
      )
      expect((await call("worktable_state", {})).status).toBe(200)
    }
    expect(answered).toBe(0)
    endPanelSessions()
    for (const response of await Promise.all(waits)) expect(response.status).toBe(200)
  } finally {
    endPanelSessions()
    delete process.env["WORKTABLE_PANEL_DIR"]
    resetPanelBuildForTests()
  }
})

it("carries a file link in pieces: an upload saved after its last piece, and a download piece by piece", async () => {
  const principal = { id: "agent:test", type: "agent" as const, displayName: "Test" }
  const piece = (
    capability: string,
    offset: number,
    bytes: Uint8Array,
    total: number
  ) =>
    createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant: { kind: "file-link", capability, offset, total },
      method: "POST",
      path: "/linked/file-links/upload",
      body: bytes,
    }).then((request) => ingress.fetch(request))
  const file = new Uint8Array(LINKED_REQUEST_MAX_BYTES + 3).map((_, i) => i % 251)
  const first = file.slice(0, LINKED_REQUEST_MAX_BYTES)
  const rest = file.slice(LINKED_REQUEST_MAX_BYTES)
  const upload = () =>
    issueFileTicket({
      kind: "upload",
      spaceId: "space",
      path: "design/archive.bin",
      mode: { kind: "create", keepBoth: true },
      identity: null,
      principal,
      actor: principal.id,
    }).token

  const token = upload()
  const started = await piece(token, 0, first, file.byteLength)
  expect(started.status).toBe(202)
  expect(await started.json()).toMatchObject({ received: LINKED_REQUEST_MAX_BYTES })
  const done = await piece(token, LINKED_REQUEST_MAX_BYTES, rest, file.byteLength)
  expect(done.status).toBe(201)
  expect(await done.json()).toMatchObject({
    path: "design/archive.bin",
    byteLength: file.byteLength,
    contentHash: createHash("sha256").update(file).digest("base64url"),
  })
  // Each piece went to disk as it came, and nothing is left there now.
  expect(await readdir(stagingDirectory())).toEqual([])
  // The link worked once.
  expect((await piece(token, 0, first, file.byteLength)).status).toBe(410)

  // Pieces that overlap, in order, save the whole file: only the last one
  // saves it, once every piece is written.
  const overlapping = issueFileTicket({
    kind: "upload",
    spaceId: "space",
    path: "design/three.bin",
    mode: { kind: "create", keepBoth: false },
    identity: null,
    principal,
    actor: principal.id,
  }).token
  const one = (offset: number) =>
    receiveUploadPiece(overlapping, offset, 3, new Uint8Array([offset + 1]))
  expect((await one(0)).status).toBe(202)
  const [second, third] = await Promise.all([one(1), one(2)])
  expect(second.status).toBe(202)
  expect(third.status).toBe(201)
  expect(await third.json()).toMatchObject({
    byteLength: 3,
    contentHash: createHash("sha256").update(new Uint8Array([1, 2, 3])).digest("base64url"),
  })
  expect(await readdir(stagingDirectory())).toEqual([])

  // A piece out of order ends the upload, and its link with it.
  const broken = upload()
  expect((await piece(broken, 0, first, file.byteLength)).status).toBe(202)
  expect((await piece(broken, 5, rest, file.byteLength)).status).toBe(409)
  expect((await piece(broken, LINKED_REQUEST_MAX_BYTES, rest, file.byteLength)).status).toBe(410)
  expect(await readdir(stagingDirectory())).toEqual([])

  // A piece claiming another path or method is refused before it is read.
  const misdirected = await createLinkedRequest({
    origin: server.url.origin,
    key,
    binding: ingress.binding,
    grant: { kind: "file-link", capability: upload(), offset: 0 },
    method: "POST",
    path: "/linked/file-links/upload",
    body: rest,
  })
  expect((await ingress.fetch(misdirected)).status).toBe(403)

  const download = issueFileTicket({
    kind: "download",
    spaceId: "space",
    path: "design/archive.bin",
    identity: null,
    principal,
    actor: principal.id,
  }).token
  const read = async (offset: number) =>
    ingress.fetch(
      await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: { kind: "file-link", capability: download, offset },
        method: "GET",
        path: "/linked/file-links/download",
      })
    )
  const head = await read(0)
  expect(head.status).toBe(200)
  expect(head.headers.get(LINKED_FILE_SIZE_HEADER)).toBe(String(file.byteLength))
  expect(head.headers.get("Content-Security-Policy")).toContain("sandbox")
  expect(new Uint8Array(await head.arrayBuffer())).toEqual(first)
  const tail = await read(LINKED_REQUEST_MAX_BYTES)
  expect(new Uint8Array(await tail.arrayBuffer())).toEqual(rest)
  // Every piece names the same content and reads the revision the first
  // one did: a later piece of a file replaced partway is refused.
  expect(head.headers.get("ETag")).toMatch(/^"/)
  expect(tail.headers.get("ETag")).toBe(head.headers.get("ETag"))
  await withStagedUpload(new Response(rest), (file) =>
    writeUploadedFile({
      spaceId: "space",
      path: "design/archive.bin",
      file,
      mode: { kind: "replace-current" },
      actor: principal.id,
      source: "mcp",
    })
  )
  const changed = await read(LINKED_REQUEST_MAX_BYTES)
  expect(changed.status).toBe(409)
  expect(await changed.json()).toMatchObject({ code: "FILE_CHANGED" })

  // A file grown on disk past what an upload or a version holds still
  // downloads, from a piece past that limit too.
  const onDisk = join(directory, "workspace", "spaces", "space", "docs", "design", "archive.bin")
  const size = FILE_VERSION_MAX_BYTES + 7
  await truncate(onDisk, size)
  const marker = await open(onDisk, "r+")
  await marker.write(rest, 0, rest.byteLength, FILE_VERSION_MAX_BYTES)
  await marker.close()
  noteSpaceChanged("space")
  const large = issueFileTicket({
    kind: "download",
    spaceId: "space",
    path: "design/archive.bin",
    identity: null,
    principal,
    actor: principal.id,
  }).token
  const past = await ingress.fetch(
    await createLinkedRequest({
      origin: server.url.origin,
      key,
      binding: ingress.binding,
      grant: { kind: "file-link", capability: large, offset: FILE_VERSION_MAX_BYTES },
      method: "GET",
      path: "/linked/file-links/download",
    })
  )
  expect(past.status).toBe(200)
  expect(past.headers.get(LINKED_FILE_SIZE_HEADER)).toBe(String(size))
  expect(new Uint8Array(await past.arrayBuffer())).toEqual(
    new Uint8Array([...rest, 0, 0, 0, 0])
  )
  // Replacing it in pieces is refused with the reason, as a new version
  // would lose it, and leaves it as it was.
  const replacing = issueFileTicket({
    kind: "upload",
    spaceId: "space",
    path: "design/archive.bin",
    mode: { kind: "replace", expectedRevision: "rev_seen" },
    identity: null,
    principal,
    actor: principal.id,
  }).token
  const refused = await piece(replacing, 0, rest, rest.byteLength)
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({
    code: "CONFLICT",
    error: expect.stringContaining("larger than 64 MiB"),
  })
  expect((await stat(onDisk)).size).toBe(size)
  expect(await readdir(stagingDirectory())).toEqual([])
}, 30_000)

it("Cloud changes or removes an agent connected straight to the device, and nothing else", async () => {
  const codex = await createAgentCredential({
    label: "codex",
    groups: permissionGroupsForLevel("edit"),
  })
  const send = async (
    method: string,
    change: Partial<Extract<LinkedRequestGrant, { kind: "direct-agent" }>>,
    path = "/linked/direct-agents"
  ) =>
    fetch(
      await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: { kind: "direct-agent", id: codex.connection.id, ...change },
        method,
        path,
        ...(method === "POST" ? { body: new Uint8Array() } : {}),
      })
    )
  // A change needs an access level, a removal none, and only this path.
  expect((await send("POST", {})).status).toBe(403)
  expect((await send("DELETE", { access: "read-only" })).status).toBe(403)
  expect((await send("POST", { access: "read-only" }, "/api/mcp")).status).toBe(
    403
  )
  // An agent the device doesn't have changes nothing.
  expect((await send("POST", { id: "acn_other", access: "read-only" })).status).toBe(404)

  const changed = await send("POST", { access: "read-only" })
  expect(changed.status).toBe(200)
  expect(await changed.json()).toEqual({ ok: true, access: "read-only" })
  expect(
    (await listAgentConnections()).find((c) => c.id === codex.connection.id)
      ?.access
  ).toBe("read-only")

  // Its Auto-reply goes with it, as when the owner removes it here.
  const { participant } = await resolveParticipant((await verifyToken(codex.token))!)
  await saveCloudTask({
    participantId: participant.id,
    url: "https://claude.example/task",
    token: "task-token",
    generation: "1",
  })
  expect((await send("DELETE", {})).status).toBe(200)
  expect(
    (await listAgentConnections()).some((c) => c.id === codex.connection.id)
  ).toBe(false)
  expect(await cloudTaskFor(participant.id)).toBeUndefined()
  expect((await send("DELETE", {})).status).toBe(404)
})

it("an agent added to the owner's Worktables carries over the one connected straight here", async () => {
  const codex = await createAgentCredential({
    label: "codex",
    groups: permissionGroupsForLevel("edit"),
  })
  await updateAgentConnection(codex.connection.id, {
    spaceIds: ["space"],
    icon: "rocket",
  })
  // It has worked here, so it is a participant in threads.
  const verified = (await verifyToken(codex.token))!
  const { participant } = await resolveParticipant(verified)
  const principalId = "oauth:codex-client:user_owner:i:laptop"
  const call = async (replaces?: string) =>
    fetch(
      await createLinkedRequest({
        origin: server.url.origin,
        key,
        binding: ingress.binding,
        grant: {
          ...grant,
          principalId,
          displayName: "Codex",
          ...(replaces ? { replaces } : {}),
        },
        method: "POST",
        path: "/api/mcp",
        body: new TextEncoder().encode(
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
        ),
      })
    )
  expect((await call(codex.connection.id)).status).toBe(200)
  // Its key is retired; it is the app through Link now, as the same
  // participant and still limited to its Space.
  expect(await verifyToken(codex.token)).toBeNull()
  const listed = await listAgentConnections()
  expect(listed.some((c) => c.id === codex.connection.id)).toBe(false)
  const moved = listed.find((c) => c.link)
  expect(moved?.participant?.id).toBe(participant.id)
  expect(moved?.spaceIds).toEqual(["space"])
  expect(moved?.icon).toBe("rocket")
  // It can still be messaged, and its Spaces are the app's alone now.
  expect((await findParticipant(participant.id))?.id).toBe(participant.id)
  await updateAgentConnection(moved!.id, { spaceIds: null })
  expect(localSpaceLimitForKey(participantKey(verified))).toBeNull()
  // Later requests name nothing to take over, and stay that participant.
  expect((await call()).status).toBe(200)
  const again = (await listAgentConnections()).filter((c) => c.link)
  expect(again).toHaveLength(1)
  expect(again[0]?.participant?.id).toBe(participant.id)
  // A connection that's gone carries nothing over.
  expect((await call(codex.connection.id)).status).toBe(200)
  // Connected straight here again, it keeps to the Spaces set for it now.
  const back = await createAgentCredential({
    label: "codex",
    groups: permissionGroupsForLevel("edit"),
  })
  expect(back.connection.id).toBe(codex.connection.id)
  await updateAgentConnection(back.connection.id, { spaceIds: ["space"] })
  expect(
    localSpaceLimitForKey(participantKey((await verifyToken(back.token))!))
  ).toEqual(new Set(["space"]))
})

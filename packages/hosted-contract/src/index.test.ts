import { describe, expect, it } from "bun:test"
import {
  BrowserAssertionClaims,
  LinkedRequestClaims,
  PublicShareProjection,
  SHARE_UNLOCK_HEADER,
  VISITOR_HEADERS,
  HOSTED_OAUTH_PERMISSION_GROUPS,
  HOSTED_OAUTH_SCOPES,
  hostedOAuthPrincipalId,
  installForAudience,
  installResourceUrl, decodeTenantBilling, encodeTenantBilling, LinkedHeartbeat, LINKED_CAPABILITIES, CLOUD_PLAN_IDS, BillingAccess, buildTenantEnv, ENV, TenantProvisionInput,
} from "./index.ts"
import fc from "fast-check"

const base = {
  cloudWorkspaceId: "ws_01CLOUD",
  spriteBaseUrl: "https://wt-tenant-abc.sprites.app",
  publicBaseUrl: "https://app.worktable.cloud",
  authServerUrl: "https://acme.authkit.app",
  ownerSubject: "user_01OWNER",
  version: "0.0.25",
  gatewaySecret: "g".repeat(43),
  browserAssertionKeyring: [
    { kid: "v1", secret: "a".repeat(43), state: "signing" as const },
  ],
}

describe("hosted OAuth connection contract", () => {
  it("shares one stable principal and enforced Worktable ceiling", () => {
    expect(hostedOAuthPrincipalId("client_1", "user_1")).toBe(
      "oauth:client_1:user_1"
    )
    // A coding agent at its own address is one member per install; a chat
    // app there keeps its one principal.
    const codex = "https://chatgpt.com/oauth/codex/client.json"
    const chatgpt = "https://chatgpt.com/oauth/app_1/client.json"
    const resource = "https://cloud.example/api/mcp/w/wt_1"
    const install = installForAudience(
      installResourceUrl(resource, "abcdefghijklmnop"),
      resource
    )
    expect(install).toBe("abcdefghijklmnop")
    expect(hostedOAuthPrincipalId(codex, "user_1", install)).toBe(
      `oauth:${codex}:user_1:i:abcdefghijklmnop`
    )
    expect(hostedOAuthPrincipalId(chatgpt, "user_1", install)).toBe(
      `oauth:${chatgpt}:user_1`
    )
    for (const audience of [
      resource,
      `${resource}/i/short`,
      `${resource}/i/abcdefghijklmnop/extra`,
      "https://cloud.example/api/mcp/w/wt_2/i/abcdefghijklmnop",
    ])
      expect(installForAudience(audience, resource)).toBeNull()
    expect(HOSTED_OAUTH_PERMISSION_GROUPS).toEqual([
      "workspace-read",
      "workspace-write",
      "conversations",
      "export",
    ])
    expect(HOSTED_OAUTH_SCOPES).toContain("docs:write")
    expect(HOSTED_OAUTH_SCOPES).toContain("threads:participate")
    expect(HOSTED_OAUTH_SCOPES).toContain("workspace:export")
  })
})

describe("public share projection contract", () => {
  it("accepts the optional link fields and still rejects anything else", () => {
    const doc = {
      kind: "doc",
      format: "markdown",
      title: "Launch plan",
      projectionHtml: "<p>Launch plan</p>",
    }
    const html = { kind: "html", title: "Status board" }
    const contentTicket = "v1.lnk_frame.1.1767225600.signature"
    const live = { rev: "rev_1", poll: 30 }
    const comments = {
      accepting: true,
      anonymousAllowed: false,
      visitorsSee: "own",
    }
    for (const projection of [
      { ...doc, comments },
      { ...html, contentTicket },
      {
        ...html,
        contentTicket,
        live,
        comments: { ...comments, visitorsSee: "all" },
      },
    ])
      expect<unknown>(PublicShareProjection.parse(projection)).toEqual(
        projection
      )
    for (const projection of [
      { ...doc, contentTicket },
      { ...doc, live },
      // A live frame without a ticket would carry the link token.
      { ...html, live },
      { ...html, contentTicket: "v1.too-short" },
      // A ticket never looks like a link token.
      { ...html, contentTicket: "T".repeat(43) },
      { ...html, contentTicket: "v1..lnk_frame.signature" },
      { ...html, contentTicket: "v1/../../../public/share/x" },
      { ...html, contentTicket, live: { ...live, token: "T".repeat(43) } },
      { ...html, contentTicket, live: { ...live, poll: 0 } },
      { ...html, comments: { ...comments, nameRequired: true } },
      { ...html, comments: { ...comments, visitorsSee: "everyone" } },
      { ...html, password: "secret" },
      { ...doc, sourceUrl: "javascript:alert(1)" },
    ])
      expect(PublicShareProjection.safeParse(projection).success).toBe(false)
    expect(SHARE_UNLOCK_HEADER).toBe("x-worktable-share-unlock")
    expect(VISITOR_HEADERS).toEqual({
      VERIFIED: "x-worktable-visitor-verified",
      KEY: "x-worktable-visitor-key",
      CLIENT: "x-worktable-visitor-client",
    })
  })
})

describe("linked request contract", () => {
  const binding = {
    installationId: "installation",
    destinationId: "a".repeat(32),
    ownerSubject: "user_owner",
    workspaceEpoch: "epoch",
    generation: 1,
    bootNonce: "boot",
  }
  const capability = "T".repeat(43)
  const ticket = "v1.lnk_frame.1.1767225600.signature"
  const visitor = {
    verified: true,
    key: "a".repeat(64),
    client: "b".repeat(32),
  }
  const parses = (grant: object, method: string, path: string) =>
    LinkedRequestClaims.safeParse({
      binding,
      grant,
      method,
      path,
      bodyDigest: "0".repeat(64),
    }).success

  it("carries today's share requests and the later ones, and nothing looser", () => {
    for (const [grant, method, path] of [
      [{ kind: "share", capability }, "GET", "/public/share"],
      [{ kind: "share", capability }, "HEAD", "/public/share/content"],
      [{ kind: "share", capability, unlock: ticket }, "GET", "/public/share"],
      // A frame's capability is its ticket, never the link token.
      [{ kind: "share", capability: ticket }, "GET", "/public/share/content"],
      [{ kind: "share", capability }, "POST", "/public/share/unlock"],
      [
        { kind: "share", capability, unlock: ticket },
        "POST",
        "/public/share/bridge",
      ],
      [
        {
          kind: "share",
          capability,
          visitor: { verified: false, key: visitor.key },
        },
        "GET",
        "/public/share/comments",
      ],
      [
        { kind: "share", capability, visitor },
        "POST",
        "/public/share/comments",
      ],
    ] as const)
      expect(parses(grant, method, path)).toBe(true)
    for (const [grant, path] of [
      [{ kind: "share" }, "/public/share"],
      [{ kind: "share", unlock: ticket }, "/public/share/content"],
      [{ kind: "share", capability: "T".repeat(15) }, "/public/share"],
      [
        { kind: "share", capability, unlock: "v1/ticket/0123456789" },
        "/public/share",
      ],
      [{ kind: "share", capability, label: "Acme" }, "/public/share"],
      [{ kind: "share", capability }, "/public/share/feed"],
      [
        {
          kind: "share",
          capability,
          visitor: { ...visitor, key: "visitor-key" },
        },
        "/public/share/comments",
      ],
      [
        {
          kind: "share",
          capability,
          visitor: { ...visitor, ip: "203.0.113.7" },
        },
        "/public/share/comments",
      ],
    ] as const)
      expect(parses(grant, "POST", path)).toBe(false)
  })

  it("takes capability names Cloud doesn't know yet and an http(s) open URL, and no other new heartbeat field", () => {
    const heartbeat = {
      workspaceEpoch: "epoch",
      bootSequence: 1,
      bootNonce: "boot",
      port: 49001,
      connected: true,
    }
    expect(LinkedHeartbeat.parse(heartbeat)).toEqual(heartbeat)
    const capabilities = [...Object.values(LINKED_CAPABILITIES), "share-later"]
    expect(LinkedHeartbeat.parse({ ...heartbeat, capabilities })).toEqual({
      ...heartbeat,
      capabilities,
    })
    for (const openUrl of [
      "http://127.0.0.1:43110",
      "https://worktable.example.com",
    ])
      expect(LinkedHeartbeat.parse({ ...heartbeat, openUrl })).toEqual({
        ...heartbeat,
        openUrl,
      })
    for (const invalid of [
      { ...heartbeat, openUrl: "javascript:alert(1)" },
      { ...heartbeat, openUrl: "127.0.0.1:43110" },
      { ...heartbeat, openUrl: `https://example.com/${"a".repeat(2048)}` },
      { ...heartbeat, capabilities: ["Share Unlock"] },
      {
        ...heartbeat,
        capabilities: Array.from({ length: 33 }, (_, i) => `c${i}`),
      },
      { ...heartbeat, version: "0.1.25" },
    ])
      expect(LinkedHeartbeat.safeParse(invalid).success).toBe(false)
    // A mark Cloud can't use is dropped; the heartbeat still counts.
    const mark = {
      name: "Notes",
      color: "teal",
      logo: { kind: "icon" as const, icon: "book" },
    }
    expect(LinkedHeartbeat.parse({ ...heartbeat, mark })).toEqual({
      ...heartbeat,
      mark,
    })
    expect(
      LinkedHeartbeat.parse({
        ...heartbeat,
        mark: {
          ...mark,
          logo: { kind: "image", data: "data:image/svg+xml;base64,PHN2Zz4=" },
        },
      }).mark
    ).toEqual({ name: "Notes", color: "teal" })
    expect(
      LinkedHeartbeat.parse({ ...heartbeat, mark: { shape: "x" } }).mark
    ).toBeUndefined()
    // A profile for Cloud's router; one it can't use is dropped the same way.
    const profile = {
      handle: "k7q2m9xd",
      name: "Notes",
      kind: "personal" as const,
      version: "0.1.56",
      spaces: [{ id: "general", name: "General" }],
    }
    expect(LinkedHeartbeat.parse({ ...heartbeat, profile }).profile).toEqual(profile)
    for (const bad of [{ ...profile, handle: "K7Q2M9XD" }, { ...profile, kind: "shared" }, { ...profile, extra: 1 }])
      expect(LinkedHeartbeat.parse({ ...heartbeat, profile: bad }).profile).toBeUndefined()
  })
})

describe("browser assertion claims", () => {
  it("never refuse a sign-in over its photo", () => {
    const claims = (picture: unknown) => ({
      iss: "https://app.worktable.cloud/_worktable/browser-assertions",
      aud: "urn:worktable:cloud:workspace:workspace_1",
      sub: "user_1",
      iat: 100,
      nbf: 95,
      exp: 160,
      jti: "00000000-0000-4000-8000-000000000000",
      wt: {
        credential: "browser",
        picture,
        workspaceId: "workspace_1",
        requestHash: "a".repeat(43),
        scopes: ["docs:read"],
        principal: { id: "workos:user_1", type: "human", displayName: "Avery" },
      },
    })
    expect(BrowserAssertionClaims.parse(claims("https://photos.example/a.png")).wt.picture).toBe(
      "https://photos.example/a.png"
    )
    for (const unusable of [null, "", "not a url", `https://p.example/${"a".repeat(3000)}`]) {
      expect(BrowserAssertionClaims.parse(claims(unusable)).wt.picture).toBeUndefined()
    }
  })
})

describe("tenant billing header", () => {
  it("round-trips any valid billing, including names outside ASCII", () => {
    fc.assert(
      fc.property(
        fc.record({
          plan: fc.constantFrom(...CLOUD_PLAN_IDS),
          peopleLimit: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: null }),
          access: fc.constantFrom(...BillingAccess.options),
          payer: fc.record({
            subject: fc.string({ minLength: 1, maxLength: 40 }),
            name: fc.string({ maxLength: 40 }),
          }),
        }),
        (billing) => {
          expect(decodeTenantBilling(encodeTenantBilling(billing))).toEqual(
            billing
          )
        }
      )
    )
  })
})

describe("buildTenantEnv", () => {
  it("keeps sharing disabled unless both isolated origins are supplied", () => {
    const disabled = buildTenantEnv(base)
    expect(disabled[ENV.SHARE_BASE_URL]).toBeUndefined()
    expect(disabled[ENV.HTML_SHARE_BASE_URL]).toBeUndefined()

    const enabled = buildTenantEnv({
      ...base,
      shareBaseUrl: "https://share.worktable.cloud/",
      htmlShareBaseUrl: "https://html.worktable-usercontent.com",
    })
    expect(enabled[ENV.SHARE_BASE_URL]).toBe("https://share.worktable.cloud")
    expect(enabled[ENV.HTML_SHARE_BASE_URL]).toBe(
      "https://html.worktable-usercontent.com"
    )
    expect(() =>
      buildTenantEnv({
        ...base,
        shareBaseUrl: "https://share.worktable.cloud",
      })
    ).toThrow()
    expect(() =>
      buildTenantEnv({
        ...base,
        shareBaseUrl: "https://share.worktable.cloud",
        htmlShareBaseUrl: "https://share.worktable.cloud/html",
      })
    ).toThrow()
  })
})

describe("TenantProvisionInput", () => {
  it("never permits an assertion key to reuse the admission secret", () => {
    expect(
      TenantProvisionInput.safeParse({
        ...base,
        browserAssertionKeyring: [
          {
            kid: "v1",
            secret: base.gatewaySecret,
            state: "signing",
          },
        ],
      }).success
    ).toBe(false)
  })
})

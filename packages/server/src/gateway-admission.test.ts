import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  ACTOR_HEADERS,
  GATEWAY_HEADER,
  gatewayAdmits,
  gatewaySecret,
  trustedGatewayPrincipal,
} from "./hosted.ts"

// Gateway admission: a hosted tenant's sprite URL is public, so a valid bearer
// could otherwise reach the instance directly and skip the cloud gateway —
// which is also how a past-due tenant would evade billing enforcement. The
// guard is admission control, never authentication.

const SECRET = "s".repeat(43)

const ENV_KEYS = ["WORKTABLE_HOSTED", "WORKTABLE_GATEWAY_SECRET"]
let saved: Record<string, string | undefined>

beforeEach(() => {
  saved = {}
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = saved[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

function req(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`http://tenant.example${path}`, { headers })
}

describe("gatewayAdmits", () => {
  it("fails closed when hosted but no secret is configured", () => {
    process.env["WORKTABLE_HOSTED"] = "1"
    expect(gatewaySecret()).toBeNull()
    expect(gatewayAdmits(req("/api/spaces"))).toBe(false)
    expect(gatewayAdmits(req("/health"))).toBe(true)
  })

  describe("hosted with a secret configured", () => {
    beforeEach(() => {
      process.env["WORKTABLE_HOSTED"] = "1"
      process.env["WORKTABLE_GATEWAY_SECRET"] = SECRET
    })

    it("REJECTS a direct request with no gateway header (the bypass)", () => {
      expect(gatewayAdmits(req("/api/spaces"))).toBe(false)
      expect(gatewayAdmits(req("/api/mcp"))).toBe(false)
      expect(gatewayAdmits(req("/"))).toBe(false)
    })

    it("rejects a wrong secret, including a prefix of the real one", () => {
      expect(
        gatewayAdmits(req("/api/mcp", { [GATEWAY_HEADER]: "wrong" }))
      ).toBe(false)
      expect(
        gatewayAdmits(
          req("/api/mcp", { [GATEWAY_HEADER]: SECRET.slice(0, -1) })
        )
      ).toBe(false)
      expect(
        gatewayAdmits(req("/api/mcp", { [GATEWAY_HEADER]: SECRET + "x" }))
      ).toBe(false)
    })

    it("does not exempt paths merely PREFIXED with /health", () => {
      expect(gatewayAdmits(req("/healthz"))).toBe(false)
      expect(gatewayAdmits(req("/health/../api/mcp"))).toBe(false)
    })
  })
})

describe("trustedGatewayPrincipal", () => {
  it("accepts actor context only with hosted admission", () => {
    const actor = {
      [ACTOR_HEADERS.ID]: "oauth:claude:user_1",
      [ACTOR_HEADERS.TYPE]: "agent",
      [ACTOR_HEADERS.NAME]: "Claude",
      [ACTOR_HEADERS.AUTHORIZED_BY]: "workos:user_1",
    }
    expect(trustedGatewayPrincipal(req("/api/mcp", actor))).toBeNull()

    process.env["WORKTABLE_HOSTED"] = "1"
    process.env["WORKTABLE_GATEWAY_SECRET"] = SECRET
    expect(trustedGatewayPrincipal(req("/api/mcp", actor))).toBeNull()
    expect(
      trustedGatewayPrincipal(
        req("/api/mcp", { ...actor, [GATEWAY_HEADER]: SECRET })
      )
    ).toEqual({
      id: "oauth:claude:user_1",
      type: "agent",
      displayName: "Claude",
      authorizedBy: "workos:user_1",
    })
  })
})

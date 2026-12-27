import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  gatewayAdmits,
  gatewaySecret,
} from "./hosted.ts"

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
})

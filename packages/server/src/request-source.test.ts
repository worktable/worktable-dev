import { describe, expect, it } from "bun:test"
import { rememberPeer, requestSource } from "./request-source.ts"

function from(peer: string, forwardedFor?: string): Request {
  const req = new Request("http://worktable.example/api/pairing/requests", {
    headers: forwardedFor ? { "X-Forwarded-For": forwardedFor } : {},
  })
  rememberPeer(req, peer)
  return req
}

describe("who sent a request", () => {
  it("is the public address that connected, never one a request claims", () => {
    expect(requestSource(from("203.0.113.7"))).toBe("203.0.113.7")
    expect(requestSource(from("203.0.113.7", "198.51.100.1"))).toBe(
      "203.0.113.7"
    )
    // Through a proxy, a tunnel, or from a neighbour, senders cannot be told
    // apart, whatever they forward.
    expect(requestSource(from("127.0.0.1", "203.0.113.9"))).toBeNull()
    expect(requestSource(from("172.18.0.5", "203.0.113.9"))).toBeNull()
    expect(requestSource(from("100.101.102.103"))).toBeNull()
    expect(requestSource(from("::1"))).toBeNull()
  })
})

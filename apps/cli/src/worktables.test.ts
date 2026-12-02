import { describe, expect, it } from "bun:test"
import { worktableOrigin } from "./worktables.ts"

describe("worktable add addresses", () => {
  it("reaches another computer over HTTPS only, and this one over plain HTTP too", () => {
    expect(worktableOrigin("acme.example.com").href).toBe("https://acme.example.com/")
    expect(worktableOrigin("https://acme.example.com/mcp").href).toBe("https://acme.example.com/")
    expect(() => worktableOrigin("http://acme.example.com")).toThrow("Use an https:// address")
    expect(() => worktableOrigin("http://10.0.0.5:7480")).toThrow("Use an https:// address")
    expect(worktableOrigin("http://127.0.0.1:7480/mcp").href).toBe("http://127.0.0.1:7480/")
    expect(worktableOrigin("localhost:7480").href).toBe("http://localhost:7480/")
  })

  it("leaves Cloud for its own sign-in", () => {
    expect(() => worktableOrigin("https://app.worktable.cloud")).toThrow("Cloud Worktables")
  })
})

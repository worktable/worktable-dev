import { afterEach, describe, expect, it, jest } from "bun:test"
import {
  CONNECTION_RECOVERY_CAP_MS,
  noteSocketStatus,
  waitForConnectionRecovery,
} from "./connection-status"

const SOCKET = "ws://worktable.test/ws?spaceId=notes"

afterEach(() => {
  noteSocketStatus(SOCKET, null)
  jest.useRealTimers()
})

describe("reconnecting after a discarded page reloads", () => {
  it("stops covering the page when the handshake stalls", () => {
    jest.useFakeTimers()
    let recovered = 0
    noteSocketStatus(SOCKET, "connecting")
    waitForConnectionRecovery(() => recovered++)
    jest.advanceTimersByTime(CONNECTION_RECOVERY_CAP_MS - 1)
    expect(recovered).toBe(0)
    jest.advanceTimersByTime(1)
    expect(recovered).toBe(1)
    noteSocketStatus(SOCKET, "connected")
    expect(recovered).toBe(1)
  })
})

import { describe, it, expect } from "bun:test"
import { Hono } from "hono"
import {
  DESKTOP_CONNECTION_PROTOCOL_VERSION,
  healthPayload,
  healthRouter,
} from "./routes/health.ts"
import {
  beginWorkspaceStartup,
  resetWorkspaceSafetyForTests,
} from "./workspace-safety.ts"
import {
  scheduleWorkspaceReplacement,
  setWorkspaceReplacementExecutor,
  type ScheduledWorkspaceReplacement,
} from "./workspace-replacement-coordinator.ts"

describe("health route", () => {
  it("returns the worktable service marker so clients can identify the server", async () => {
    const app = new Hono()
    app.route("/health", healthRouter)
    const res = await app.fetch(new Request("http://localhost/health"))
    expect(res.status).toBe(200)
    const body = (await res.json()) as ReturnType<typeof healthPayload>
    expect(body.ok).toBe(true)
    // The CLI's healthCheck requires this marker to avoid treating a foreign
    // process answering /health with {"ok":true} as a running Worktable.
    expect(body.service).toBe("worktable")
    expect(body.desktopConnection).toEqual({
      protocolVersion: DESKTOP_CONNECTION_PROTOCOL_VERSION,
      provider: "selfHosted",
    })
  })

  it("is not ready until this server start has opened its workspace and finished what requests wait on", async () => {
    try {
      // A start that was abandoned with work still running.
      let finishAbandoned = () => {}
      beginWorkspaceStartup().track(
        new Promise<void>((resolve) => {
          finishAbandoned = resolve
        })
      )

      const startup = beginWorkspaceStartup()
      expect(healthPayload()).toMatchObject({
        ready: false,
        readiness: "starting",
      })
      let finishSeed = () => {}
      const seed = startup.track(
        new Promise<void>((resolve) => {
          finishSeed = resolve
        })
      )
      startup.opened()
      // The abandoned start's work settling says nothing about this one.
      finishAbandoned()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(healthPayload().readiness).toBe("starting")

      finishSeed()
      await seed
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(healthPayload()).toMatchObject({
        ready: true,
        readiness: "ready",
      })
    } finally {
      resetWorkspaceSafetyForTests()
    }
  })

  it("says a replacement is running for as long as it refuses workspace requests", async () => {
    let running: ScheduledWorkspaceReplacement | null = null
    setWorkspaceReplacementExecutor((replacement) => {
      running = replacement
    })
    try {
      scheduleWorkspaceReplacement({
        stagingPath: "",
        backupPath: "",
        contentCheckpoint: "",
        onSucceeded: async () => {},
        onFailed: async () => {},
      })
      expect(healthPayload()).toMatchObject({
        ready: false,
        readiness: "replacing",
      })
      while (!running) await new Promise((resolve) => setTimeout(resolve, 0))
      await (running as ScheduledWorkspaceReplacement).onSucceeded()
      expect(healthPayload().readiness).not.toBe("replacing")
    } finally {
      setWorkspaceReplacementExecutor(null)
    }
  })

  it("marks hosted processes for the separate Worktable Cloud provider", () => {
    const previous = process.env["WORKTABLE_HOSTED"]
    process.env["WORKTABLE_HOSTED"] = "1"
    try {
      expect(healthPayload().desktopConnection).toEqual({
        protocolVersion: DESKTOP_CONNECTION_PROTOCOL_VERSION,
        provider: "cloud",
      })
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_HOSTED"]
      else process.env["WORKTABLE_HOSTED"] = previous
    }
  })

  it("keeps host instance tokens in an unexposed response header", async () => {
    const previous = process.env["WORKTABLE_HOST_INSTANCE_TOKEN"]
    process.env["WORKTABLE_HOST_INSTANCE_TOKEN"] = "desktop-123"
    try {
      const app = new Hono()
      app.route("/health", healthRouter)
      const res = await app.fetch(new Request("http://localhost/health"))
      expect(res.headers.get("X-Worktable-Host-Instance")).toBe("desktop-123")
      expect(await res.json()).not.toHaveProperty("instanceToken")
      expect(healthPayload()).not.toHaveProperty("instanceToken")
      expect(healthPayload()).not.toHaveProperty("password")
      expect(healthPayload()).not.toHaveProperty("workspace")
      expect(healthPayload()).not.toHaveProperty("path")
    } finally {
      if (previous === undefined) {
        delete process.env["WORKTABLE_HOST_INSTANCE_TOKEN"]
      } else {
        process.env["WORKTABLE_HOST_INSTANCE_TOKEN"] = previous
      }
    }
  })
})

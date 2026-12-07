import { Hono } from "hono"
import { timingSafeEqual } from "node:crypto"
import { isHosted } from "../hosted.ts"
import { LOCAL_PROOF_HEADER } from "../local-host.ts"
import { VERSION } from "../release-info.ts"
import { isWorkspaceReplacementScheduled } from "../workspace-replacement-coordinator.ts"
import { workspaceReadiness, type WorkspaceReadiness } from "../workspace-safety.ts"
import { workspaceStorageUpgradeState, type WorkspaceStorageUpgradeState } from "../workspace-storage-upgrade.ts"

const startTime = Date.now()
export const DESKTOP_CONNECTION_PROTOCOL_VERSION = 1

export interface DesktopConnectionHealth {
  protocolVersion: 1
  provider: "selfHosted" | "cloud"
}

/** Why the Worktable is not being served, as a code. */
export type HealthReadiness =
  | WorkspaceReadiness
  | "upgrading"
  | "upgrade-blocked"
  | "replacing"

export interface HealthResponse {
  /** The process answers. It says nothing about the Worktable; `ready` does. */
  ok: true
  service: "worktable"
  version: string
  uptime: number
  desktopConnection: DesktopConnectionHealth
  workspaceStorage: WorkspaceStorageUpgradeState
  /**
   * True while the Worktable is open and served. A brief write pause for a
   * snapshot does not change it; see WorkspaceReadiness.
   */
  ready: boolean
  readiness: HealthReadiness
}

// Read from state the server already holds: nothing here touches the disk.
function healthReadiness(storage: WorkspaceStorageUpgradeState): HealthReadiness {
  if (storage === "upgrading") return "upgrading"
  if (storage === "blocked") return "upgrade-blocked"
  // An import, restore or clear refuses workspace requests while it runs.
  if (isWorkspaceReplacementScheduled()) return "replacing"
  return workspaceReadiness()
}

export const healthRouter = new Hono()

export function healthPayload(): HealthResponse {
  const workspaceStorage = workspaceStorageUpgradeState()
  const readiness = healthReadiness(workspaceStorage)
  return {
    ok: true,
    ready: readiness === "ready",
    readiness,
    // Stable marker so clients can distinguish a Worktable server from any other
    // process that happens to answer /health with {"ok":true}.
    service: "worktable",
    workspaceStorage,
    // The real installed version (stamped by the installer). The update UI polls
    // /health after a restart and compares this to confirm the new build is live.
    version: VERSION,
    uptime: Math.floor((Date.now() - startTime) / 1000),
    desktopConnection: {
      protocolVersion: DESKTOP_CONNECTION_PROTOCOL_VERSION,
      provider: isHosted() ? "cloud" : "selfHosted",
    },
  }
}

healthRouter.get("/", (c) => {
  const instanceToken = process.env["WORKTABLE_HOST_INSTANCE_TOKEN"]?.trim()
  if (instanceToken) c.header("X-Worktable-Host-Instance", instanceToken)
  const expectedProof = process.env["WORKTABLE_LOCAL_PROOF_TOKEN"]?.trim()
  const suppliedProof = c.req.header(LOCAL_PROOF_HEADER)?.trim()
  if (expectedProof && suppliedProof) {
    const expected = Buffer.from(expectedProof)
    const supplied = Buffer.from(suppliedProof)
    if (
      expected.length === supplied.length &&
      timingSafeEqual(expected, supplied)
    ) {
      c.header(LOCAL_PROOF_HEADER, "verified")
    }
  }
  return c.json(healthPayload())
})

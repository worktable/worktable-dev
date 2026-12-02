import { Hono } from "hono"
import { requireIdentity } from "../auth.ts"
import { logError } from "../debug-log.ts"
import { DocumentFilesystemCoordinator } from "../document-filesystem-coordinator.ts"
import { routeLocateRouter } from "../routes/route-locate.ts"
import { handleRemoteMcpRequest } from "../routes/mcp.ts"
import { runWithTeamRequestScope } from "../team-database.ts"
import { WorkspaceWatcher } from "../watcher.ts"
import { notifyWorkspaceChangeAndWait } from "../workspace-events.ts"
import { mcpModernEraEnabled } from "./surface.ts"

/**
 * This computer's Worktable served inside the calling process, for the CLI's
 * routing bridge while the app is closed. It answers `/mcp` and
 * `/api/route/locate` as the running server does, through the same handlers,
 * so an agent's key makes it the same member either way. As from a stdio
 * server, nothing serves file links.
 *
 * Only a request with a key is answered: a loopback request without one would
 * otherwise act as the owner.
 *
 * It watches the workspace as the server does, so what another process writes
 * (another agent's bridge, a sync) reaches this one's pending list and indexes.
 * The watcher lives as long as the process.
 */
export function inProcessAgentFetch(): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  const coordinator = new DocumentFilesystemCoordinator({
    emit: notifyWorkspaceChangeAndWait,
    onError: (error) => console.error("[document-filesystem] coordination error:", logError(error)),
  })
  new WorkspaceWatcher({ onDocumentChange: (event) => coordinator.note(event) }).start()

  const app = new Hono()
  app.use("*", async (c, next) => {
    if (!c.req.header("Authorization")?.startsWith("Bearer ")) return c.json({ error: "Unauthorized" }, 401)
    return next()
  })
  app.use("*", (_c, next) => runWithTeamRequestScope(next))
  app.use("/mcp", requireIdentity())
  app.all("/mcp", (c) =>
    handleRemoteMcpRequest(c.req.raw, c.get("identity"), new URL(c.req.url).origin, {
      inProcess: true,
      modernEra: mcpModernEraEnabled(),
    })
  )
  app.route("/api/route", routeLocateRouter)
  return async (input, init) => app.fetch(input instanceof Request ? input : new Request(input, init))
}

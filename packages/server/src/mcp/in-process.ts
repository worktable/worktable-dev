import { Hono } from "hono"
import { routeLocateRouter } from "../routes/route-locate.ts"
import { mcpRouter } from "../routes/mcp.ts"
import { runWithTeamRequestScope } from "../team-database.ts"

/**
 * This computer's Worktable served inside the calling process, for the CLI's
 * routing bridge while the app is closed. It answers `/mcp` and
 * `/api/route/locate` exactly as the running server does, through the same
 * routes, so an agent's key makes it the same member either way.
 *
 * Only a request with a key is answered: a loopback request without one would
 * otherwise act as the owner.
 */
export function inProcessAgentFetch(): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  const app = new Hono()
  app.use("*", async (c, next) => {
    if (!c.req.header("Authorization")?.startsWith("Bearer ")) return c.json({ error: "Unauthorized" }, 401)
    return next()
  })
  app.use("*", (_c, next) => runWithTeamRequestScope(next))
  app.route("/mcp", mcpRouter)
  app.route("/api/route", routeLocateRouter)
  return async (input, init) => app.fetch(input instanceof Request ? input : new Request(input, init))
}

// `node dist/router.js`: the agent's one Worktable tools entry, which the
// Gateway writes when agent previews are on. See src/router-server.ts.
import { version } from "./package.json"
import { knownProfilesIn, parseRoutes, ROUTES_VARIABLE, STATE_VARIABLE } from "./src/router-host.js"
import { serveRouter } from "./src/router-server.js"
import { McpWorktableClient } from "./src/worktable-client.js"

function log(line: string): void {
  process.stderr.write(`[Worktable tools] ${line}\n`)
}

const routes = parseRoutes(process.env[ROUTES_VARIABLE])
if (!routes || routes.worktables.length === 0) {
  log("This entry lists no Worktables. Restart the OpenClaw Gateway to write it again.")
  process.exit(1)
}

await serveRouter({
  routes,
  version,
  input: process.stdin,
  output: process.stdout,
  connect: (worktable) => new McpWorktableClient(worktable.server, worktable.token),
  ...(process.env[STATE_VARIABLE] ? { known: knownProfilesIn(process.env[STATE_VARIABLE]) } : {}),
  log,
})

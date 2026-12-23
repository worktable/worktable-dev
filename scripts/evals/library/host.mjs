import { Hono } from "hono"
// A single reusable Bun process serves one disposable Worktable at a time.
// Only the parent process can change snapshots, via stdin. Each trial has a fresh port.
import { appendFileSync, cpSync, mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
const tree = resolve(process.argv[2])
const src = tree + "/packages/server/src/"
const { mcpRouter } = await import(src + "routes/mcp.ts")
const appRouter = new Hono().route("/mcp", mcpRouter)
const { setWorkspaceRootOverride } = await import(src + "workspace.ts")
const { setAppDirOverride } = await import(src + "app-storage.ts")
const { changeSetup, OWNER_SETUP_KEY } = await import(src + "personal-setup.ts")
const { createToken } = await import(src + "token-store.ts")
const { AGENT_RULES_LINE, agentRulesLineFor } = await import(
  tree + "/packages/types/src/agent-rules.ts"
)
let server
for await (const input of createInterface({ input: process.stdin })) {
  if (server) await server.stop(true)
  const { folder, fixture } = JSON.parse(input)
  const ws = join(folder, "ws")
  const app = join(folder, "app")
  mkdirSync(folder, { recursive: true })
  cpSync(join(fixture, "ws"), ws, {
    recursive: true,
    errorOnExist: true,
    force: false,
  })
  cpSync(join(fixture, "app"), app, {
    recursive: true,
    errorOnExist: true,
    force: false,
  })
  setWorkspaceRootOverride(ws)
  setAppDirOverride(app)
  // Personal preferences are keyed by absolute workspace path. Set them
  // for this fresh deployment after the fixture has moved.
  const mode = fixture.split("/").pop()
  if (mode === "ask" || mode === "requested") {
    await changeSetup(OWNER_SETUP_KEY, (setup) => ({
      ...setup,
      librarySkillMode: mode,
    }))
  }
  const { token } = await createToken({
    agent: "eval-" + crypto.randomUUID(),
    scopes: ["*"],
  })
  const log = (data) =>
    appendFileSync(join(folder, "events.jsonl"), JSON.stringify(data) + "\n")
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      const url = new URL(request.url)
      if (
        url.pathname !== "/mcp" ||
        request.headers.get("authorization") !== "Bearer " + token
      )
        return new Response(null, { status: 401 })
      const body =
        request.method === "POST"
          ? await request
              .clone()
              .json()
              .catch(() => null)
          : null
      const result = await appRouter.fetch(request)
      if (body?.method && result.status !== 202 && request.method === "POST") {
        const raw = await result.clone().text()
        const json =
          raw.startsWith("data:") || raw.startsWith("event:")
            ? raw
                .split("\n")
                .find((line) => line.startsWith("data:"))
                ?.slice(5)
            : raw
        let reply
        try {
          reply = JSON.parse(json)
        } catch {}
        const value = reply?.result
        if (value?.instructions)
          writeFileSync(join(folder, "instructions.txt"), value.instructions)
        const args = body.params?.arguments || {}
        const row = {
          method: body.method,
          name: body.params?.name,
          args,
          http: result.status,
          error: !!(reply?.error || value?.isError || !reply),
          tools: value?.tools?.length,
          resources: value?.resources?.length,
          result: value?.structuredContent,
          errorText:
            reply?.error?.message ||
            (value?.isError ? value.content?.[0]?.text : undefined),
        }
        log(row)
      }
      return result
    },
  })
  console.log(
    "READY " +
      JSON.stringify({
        url: "http://127.0.0.1:" + server.port + "/mcp",
        token,
        rule: AGENT_RULES_LINE,
        claudeRule: agentRulesLineFor?.(["claude-code"]) ?? AGENT_RULES_LINE,
        codexRule: agentRulesLineFor?.(["codex"]) ?? AGENT_RULES_LINE,
      })
  )
}
if (server) await server.stop(true)
process.exit()

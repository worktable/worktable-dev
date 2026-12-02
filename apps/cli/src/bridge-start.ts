import { localHttpOrigin, VERSION } from "@worktable/server/local"
import { applyRuntimeConfig, readConfig } from "./config.ts"
import { inspectWorkspaceRuntime, samePath } from "./local-worktable.ts"
import type { ThisComputer } from "./router-bridge.ts"
import { UsageError } from "./style.ts"
import { agentPreviewsOn, ROUTED_PROGRAMS, type RoutedProgram } from "./worktables.ts"

// `worktable mcp --client <program>` starts here, without loading the rest of
// the CLI: Codex starts a turn without a server's tools when the server
// hasn't answered within about 5 seconds.

/** Whether these arguments start the routing bridge. */
export function startsRoutingBridge(argv: readonly string[]): boolean {
  return argv[0] === "mcp" && (argv[1] === "--client" || argv[1]?.startsWith("--client=") === true)
}

/** The program named by `--client <id>` or `--client=<id>`. */
export function bridgeClient(argv: readonly string[]): string | undefined {
  const flag = argv[1] ?? ""
  return flag.startsWith("--client=") ? flag.slice("--client=".length) : argv[2]
}

/**
 * `worktable mcp --client <program>`: the routing bridge on stdio, for Codex
 * and Claude Code with agent previews on. With previews off it still starts,
 * and every call says to turn them on, which a program shows its agent where
 * a server that failed to start would show only that it failed.
 */
export async function runRoutingBridge(client: string | undefined): Promise<void> {
  if (!client || !(ROUTED_PROGRAMS as readonly string[]).includes(client)) {
    throw new UsageError(`Use --client with ${ROUTED_PROGRAMS.join(" or ")}.`)
  }
  const { runRouterBridge } = await import("./router-bridge.ts")
  let here: Promise<ThisComputer> | undefined
  // Settled once per connection to it: the running server when one serves
  // this workspace, else in this process. A refused connection asks again.
  const thisComputer = async (): Promise<ThisComputer> => {
    const config = readConfig()
    const runtime = await inspectWorkspaceRuntime(config.workspace, 500).catch(() => null)
    if (runtime?.endpointVerified && samePath(runtime.workspacePath, config.workspace)) {
      return { endpoint: `${localHttpOrigin(runtime.host, runtime.port)}/mcp` }
    }
    here ??= (async () => {
      applyRuntimeConfig(config)
      const { inProcessAgentFetch } = await import("@worktable/server/mcp-in-process")
      return { endpoint: config.mcp.endpoint, fetch: inProcessAgentFetch() }
    })()
    return here
  }
  await runRouterBridge({
    program: client as RoutedProgram,
    version: VERSION,
    previewsOn: agentPreviewsOn(),
    thisComputer,
  })
  // An in-process Worktable keeps timers of its own; the program is gone.
  process.exit(0)
}

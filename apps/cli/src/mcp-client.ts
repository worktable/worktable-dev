import { VERSION } from "@worktable/server/release-info"
import { runRouterBridge } from "./router-bridge.ts"
import { readRouterState } from "./router-state.ts"
import { agentPreviewsOn, ROUTED_PROGRAMS, type RoutedProgram } from "./routed-programs.ts"
import { UsageError } from "./style.ts"

// `worktable mcp --client <program>` starts here (main.ts), not in index.ts.
// Claude Code gives a stdio server about 2.5 s to answer its first message
// before it falls back to an older revision for the whole session, and a busy
// laptop is slow to load code. So this path answers from router.json and the
// tool list cache, and leaves the server runtime and the rest of the CLI
// (index.ts) until a call needs this computer's Worktable. It must not import
// either; mcp-client.test.ts checks.

/** The program `worktable mcp --client <program>` names, when that is the whole command and the program is one the bridge serves. */
export function routingBridgeProgram(args: readonly string[]): RoutedProgram | null {
  if (args[0] !== "mcp") return null
  const client =
    args.length === 3 && args[1] === "--client"
      ? args[2]
      : args.length === 2 && args[1]?.startsWith("--client=")
        ? args[1].slice("--client=".length)
        : undefined
  return (ROUTED_PROGRAMS as readonly (string | undefined)[]).includes(client) ? (client as RoutedProgram) : null
}

/**
 * The routing bridge on stdio, for Codex and Claude Code with agent previews
 * on. With previews off it still starts, and every call says to turn them on,
 * which a program shows its agent where a server that failed to start would
 * show only that it failed.
 */
export async function runRoutingBridge(client: string | undefined): Promise<void> {
  if (!client || !(ROUTED_PROGRAMS as readonly string[]).includes(client)) {
    throw new UsageError(`Use --client with ${ROUTED_PROGRAMS.join(" or ")}.`)
  }
  await runRouterBridge({
    program: client as RoutedProgram,
    version: VERSION,
    previewsOn: agentPreviewsOn(),
    thisComputer: async () => (await import("./index.ts")).thisComputerForBridge(),
    warm: () => {
      if (!servesThisComputer()) return
      void import("./index.ts")
        .then((cli) => cli.prepareThisComputerForBridge())
        .catch(() => undefined)
    },
  })
  // An in-process Worktable keeps timers of its own; the program is gone.
  process.exit(0)
}

function servesThisComputer(): boolean {
  try {
    return readRouterState()?.worktables.some((worktable) => worktable.kind === "this-computer") ?? false
  } catch {
    return false
  }
}

import { CONTENTS_WORKER_COMMAND } from "@worktable/server/contents-protocol"

// The CLI's entry point. `worktable mcp --client <program>` takes a light path
// that answers its program before loading the rest of the CLI (mcp-client.ts);
// every other command runs index.ts. Nothing here may import either statically.
//
// The local server parses files for their contents in a worker that is this
// same executable, started as `worktable contents-worker` (contents-lane.ts),
// as the hosted server's executable is (server-entry.ts).

export async function runCli(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] === CONTENTS_WORKER_COMMAND) {
    const { runContentsWorker } = await import("@worktable/server/contents-worker")
    await runContentsWorker()
  }
  if (args[0] === "mcp" && args[1]?.startsWith("--client")) {
    const bridge = await import("./mcp-client.ts")
    const program = bridge.routingBridgeProgram(args)
    if (program) {
      try {
        await bridge.runRoutingBridge(program)
      } catch (error) {
        process.stderr.write(`Fatal: ${error instanceof Error ? error.message : String(error)}\n`)
        process.exit(1)
      }
      return
    }
  }
  const { runMain } = await import("./index.ts")
  await runMain()
}

if (import.meta.main) {
  void runCli()
}

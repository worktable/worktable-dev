#!/usr/bin/env bun
// The installed CLI's entry. `worktable mcp --client <program>` loads only the
// routing bridge, so it answers within the program's start-up limit;
// everything else loads the whole CLI.
const argv = process.argv.slice(2)
const { startsRoutingBridge, bridgeClient, runRoutingBridge } = await import("../src/bridge-start.ts")
if (startsRoutingBridge(argv)) {
  try {
    await runRoutingBridge(bridgeClient(argv))
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
} else {
  const { runMain } = await import("../src/index.ts")
  await runMain()
}

// The part of the server a CLI command needs to serve an agent on this
// computer: where the app keeps its files, this computer's running Worktable,
// and which tools agents see. It stays small, so `worktable mcp --client`
// answers a program within its start-up limit without loading the rest of the
// server, which `./runtime` does.

export { ensureAppDir, getAppDir } from "./app-storage.ts"
export { classifyWorkspaceTarget, getWorkspaceRoot } from "./workspace.ts"
export {
  findLocalWorkspaceByPath,
  inspectLocalRuntimeDetailed,
  localClientHost,
  localHttpOrigin,
} from "./local-host.ts"
export { configuredMcpSurface } from "./mcp/surface.ts"
export { VERSION } from "./release-info.ts"

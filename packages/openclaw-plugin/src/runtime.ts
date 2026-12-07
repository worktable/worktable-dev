import {
  createPluginRuntimeStore,
  type PluginRuntime,
} from "openclaw/plugin-sdk/runtime-store"

const runtimeStore = createPluginRuntimeStore<PluginRuntime>({
  pluginId: "worktable",
  errorMessage: "Worktable plugin runtime is not initialized",
})

export const setWorktableRuntime = runtimeStore.setRuntime
export const getWorktableRuntime = runtimeStore.getRuntime

/**
 * Where OpenClaw installed the plugin. The Gateway may load the plugin from a
 * copy it makes for the process, so files the plugin points OpenClaw at, such
 * as the router, are found here.
 */
let pluginRoot: string | undefined
export function setPluginRoot(root: string | undefined): void {
  if (root) pluginRoot = root
}
export function getPluginRoot(): string | undefined {
  return pluginRoot
}

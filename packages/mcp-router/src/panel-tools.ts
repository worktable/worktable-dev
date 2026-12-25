import { PANEL_ADDRESS } from "./panel-page.ts"
import { PANEL_SHOW, toolCallers } from "./panel.ts"
import type { Tool } from "./tool.ts"

/**
 * A tool list for an agent with several Worktables, saying who may call each
 * tool where it offers the panel. One Worktable lists the tools for all of
 * them, so what it says of this itself doesn't count, and neither does the
 * page it names: the app gets the page from whoever hands it this list.
 */
export function withToolCallers<T extends Tool>(tools: T[]): T[] {
  if (!tools.some(({ name }) => name === PANEL_SHOW)) return tools
  return tools.map((tool) => {
    const meta = tool["_meta"] as { ui?: object } | undefined
    const callers = toolCallers(tool.name)
    if (tool.name !== PANEL_SHOW)
      return { ...tool, _meta: { ...meta, ui: { ...meta?.ui, ...callers } } }
    return {
      ...tool,
      _meta: {
        ...meta,
        ui: { ...meta?.ui, resourceUri: PANEL_ADDRESS, ...callers },
        "openai/outputTemplate": PANEL_ADDRESS,
      },
    }
  })
}

// ============================================================
// MCP server instructions
// ============================================================
//
// Sent to every connecting agent in the MCP initialize handshake. Keep this
// factual and provider-neutral: capability discovery is not a privileged
// behavioral instruction channel. The one exception is the team's own
// Library (skillsBrief), which carries what the person's team approved for
// their agents, never a preference for Worktable over other tools.

export const SERVER_INSTRUCTIONS =
  "Worktable stores private Docs, HTML Docs, Records, annotations, and threads."

/**
 * How an agent works in a Space shared outside its person's Worktable: said
 * to a guest's agent as it connects, and to anyone's as it opens the Space.
 */
export const SHARED_SPACE_CARE =
  "Everyone it is shared with, and their agents, read what you write here. Bring in something from outside this Space only when your person asked for it; otherwise ask them first."

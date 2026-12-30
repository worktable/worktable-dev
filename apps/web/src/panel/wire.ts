// What the panel's tools take and answer; the server's side is
// packages/server/src/mcp/panel.

export interface PanelResponse {
  status: number
  headers: Record<string, string>
  text?: string
  base64?: string
  parts?: number
  whole?: string
}

export type PanelFrame = { socket: string } & (
  | { type: "open" }
  | { type: "close"; code: number; reason: string }
  | { type: "text"; data: string }
  | { type: "bytes"; data: string }
)

export type ListenAnswer = { frames: PanelFrame[]; seq: number } | { ended: true }

export const TOOLS = {
  load: "worktable_panel_load",
  save: "worktable_panel_save",
  listen: "worktable_panel_listen",
  type: "worktable_panel_type",
} as const

/**
 * What one call may carry, in characters. No app says; the least any was seen
 * to take is 256 KB (T3 Code), the call's own wrapping included.
 */
export const CALL_BYTES = 240_000
/** How much of a call bytes take, sent as base64. */
export const callBytes = (length: number) => Math.ceil(length / 3) * 4 + 3
/** Before the name of a frame whose parts went ahead; never in base64. */
export const AHEAD = "ahead:"

export function toBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
  return bytes
}

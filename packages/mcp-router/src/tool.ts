/** The router's own minimal shapes of MCP's `Tool` and `CallToolResult`. */
export interface Tool {
  name: string
  inputSchema: object
  annotations?: { readOnlyHint?: boolean; [key: string]: unknown }
  [key: string]: unknown
}

export interface ToolContent {
  type: string
  text?: string
  [key: string]: unknown
}

export interface ToolResult {
  content: ToolContent[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
  [key: string]: unknown
}

/** A result built from data, in the form a Worktable answers: the data as JSON, then any lines. */
export function dataResult(data: Record<string, unknown>, lines: string[] = []): ToolResult {
  const { notices, ...rest } = data
  const text = [
    ...lines,
    ...(typeof notices === "string" && notices ? [notices] : []),
  ]
  return {
    content: [{ type: "text", text: JSON.stringify(rest) }, ...text.map((line) => ({ type: "text", text: line }))],
    structuredContent: data,
  }
}

/**
 * What a host throws when it sent a call and no answer came in time: unlike a
 * Worktable that couldn't be reached, the call may have been carried out.
 */
export class NoAnswerInTime extends Error {
  readonly noAnswerInTime = true
  constructor(message = "The Worktable didn't answer in time.") {
    super(message)
  }
}

/** Whether `error` says a call was sent and went unanswered, from any copy of this package. */
export function isNoAnswerInTime(error: unknown): boolean {
  return (error as { noAnswerInTime?: unknown } | null)?.noAnswerInTime === true
}

// The actions the app last heard of, and what each one does here.

import { send, type EmbeddedAction, type EmbeddedHeader } from "./bridge"

/** What a WebView can't do: it has no tabs, and can't print a frame alone. */
const NOT_HERE = new Set(["open-new-tab", "print-html", "print-pdf"])

/** Newer versions of the app print the page it shows. */
export const offerPrint = () => void NOT_HERE.delete("print-pdf")

export interface HeaderAction extends EmbeddedAction {
  run: () => void
}

let actions: HeaderAction[] = []
let sent = ""

/** Do one of the actions the header last sent. */
export function runAction(id: string): void {
  const action = actions.find((candidate) => candidate.id === id)
  if (!action?.disabled) action?.run()
}

/** The app hears of what changed, not of every render. */
export function publish(
  header: Omit<EmbeddedHeader, "actions">,
  next: HeaderAction[]
): void {
  actions = next.filter((action) => !NOT_HERE.has(action.id))
  const message = {
    type: "header" as const,
    ...header,
    actions: actions.map((action) => ({ ...action, run: undefined })),
  }
  const text = JSON.stringify(message)
  if (text === sent) return
  sent = text
  send(message)
}

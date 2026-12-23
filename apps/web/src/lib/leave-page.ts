// Going to an address in place of the app, as a full load. The panel in a
// chat app (src/panel) runs the same pages with no address of its own, where
// a load would only leave it blank, so it answers these itself.

type Leave = (url: string, replace: boolean) => void

let leave: Leave = (url, replace) => {
  if (replace) window.location.replace(url)
  else window.location.assign(url)
}

let path = () => window.location.pathname

export function leavePage(url: string, options?: { replace?: boolean }): void {
  leave(url, options?.replace ?? false)
}

/** The path of the page the person is on. */
export function shownPath(): string {
  return path()
}

export function handleLeavingPage(handler: Leave, shown: () => string): void {
  leave = handler
  path = shown
}

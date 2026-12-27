// One place that knows of every dialog, drawer, popover, menu and select, for
// a host whose own Back button closes them (the web app's embedded mode).
// Nobody listens in an ordinary browser: there both hooks do nothing.

interface OverlayProps {
  open?: boolean
  defaultOpen?: boolean
  // Each primitive passes its own change details, or none.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onOpenChange?: (open: boolean, ...details: any[]) => void
}

interface OverlayHooks {
  root: <Props extends OverlayProps>(props: Props) => Props
  shown: (open: boolean, close: () => void) => void
}

let hooks: OverlayHooks = { root: (props) => props, shown: () => {} }

/** Follow every overlay from here on. Call it before the first render. */
export function followOverlays(next: OverlayHooks): void {
  hooks = next
}

/** The props of an overlay's root, for whoever follows overlays. */
export function useOverlayRoot<Props extends OverlayProps>(props: Props): Props {
  return hooks.root(props)
}

/** Something that covers or stands in for the page without a root of its own. */
export function useOverlayShown(open: boolean, close: () => void): void {
  hooks.shown(open, close)
}

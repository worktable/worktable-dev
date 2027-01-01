// The header and route can ask for the same pack in one render. The frame's
// loader shares the transfer, but only the first caller waits for execution.
function pagePack<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined
  return () =>
    (pending ??= load().finally(() => {
      pending = undefined
    }))
}

export const guestHome = pagePack(() => import("./guest-home"))
export const guestFolder = pagePack(() => import("./guest-folder"))

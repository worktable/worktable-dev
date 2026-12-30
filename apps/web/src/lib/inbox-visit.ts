// A Doc opened from an Inbox item can be read and answered in one go. Which
// visit belongs to which item is kept in the tab, for a reload and for Back.
// The same Doc opened some other way is only a Doc.
const KEY = "worktable:inbox-visit"

/** An item led to this page. A thread has its own place to answer. */
export function startInboxVisit(item: string, path: string) {
  if (!/\/documents\/|\/library(\/|$)/.test(path)) return
  try {
    sessionStorage.setItem(KEY, JSON.stringify([path, item]))
  } catch {
    // The page opens without it.
  }
}

/** A skill's link becomes the address of the library it is in. */
const named = (path: string) => path.replace(/^\/library\/.*\//, "/library/")

/** The Inbox item this page was opened from; `place` is its one in history. */
export function inboxVisit(path: string, place: number): string | undefined {
  try {
    const [at, item, first] = JSON.parse(sessionStorage.getItem(KEY)!) as [
      string,
      string,
      number?,
    ]
    if (named(at) !== named(path)) return
    if (first === undefined)
      sessionStorage.setItem(KEY, JSON.stringify([at, item, place]))
    return first === undefined || first === place ? item : undefined
  } catch {
    return
  }
}
